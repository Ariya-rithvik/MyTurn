"""MyTurn local inference. No audio/video files, uploads to third parties or request logs."""
import os, sys, time, json, math, gc, argparse, traceback, threading, secrets
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(os.environ.get("MYTURN_RUNTIME", r"D:\MyTurnRuntime"))
LP = ROOT / "LivePortrait-9b294b3d0536135442ea73cb01e6cb3ca7029dd3"
OV = ROOT / "OpenVoice-74a1d147b17a8c3092dd5430504bd83ef6c7eb23"
sys.path[:0] = [str(LP), str(OV)]
import torch
import cv2
import numpy as np
import yaml
from scipy.signal import resample_poly
from src.utils.helper import load_model
from src.utils.camera import get_rotation_matrix, headpose_pred_to_degree
from openvoice.models import SynthesizerTrn

DEVICE = 'cuda' if torch.cuda.is_available() else 'cpu'
torch.set_num_threads(min(5, os.cpu_count() or 1))
torch.set_float32_matmul_precision('high')
cv2.setNumThreads(1)


class Animator:
    def __init__(self):
        cfg = yaml.safe_load((LP / 'src/config/models.yaml').read_text(encoding='utf8'))
        def module(name):
            group = 'retargeting_models' if name.startswith('stitching') else 'base_models'
            return load_model(str(ROOT / 'liveportrait' / group / (name + '.pth')), cfg, DEVICE, name)
        self.extract = module('appearance_feature_extractor')
        self.motion = module('motion_extractor')
        self.warp = module('warping_module')
        self.decode = module('spade_generator')
        self.controls = module('stitching_retargeting_module')

    @torch.inference_mode()
    def prepare(self, image, lip):
        crop = cv2.resize(image, (256,256), interpolation=cv2.INTER_AREA)
        rgb = torch.from_numpy(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)).to(DEVICE)
        x = rgb.permute(2,0,1)[None].float() / 255
        p = self.motion(x)
        kp, exp = [p[k].reshape(1,21,3) for k in ('kp','exp')]
        scale = p['scale'].reshape(1,1,1)
        shift = p['t'].reshape(1,1,3).clone()
        shift[:,:,2] = 0
        angles = [headpose_pred_to_degree(p[k]) for k in ('pitch','yaw','roll')]
        original = scale*(kp @ get_rotation_matrix(*angles) + exp) + shift
        return self.extract(x), original, kp, exp, scale, shift, angles, lip

    @torch.inference_mode()
    def render(self, source, values):
        features, original, kp, exp, scale, shift, angles, lip = source
        def val(name):
            n = float(values.get(name, 0))
            if not math.isfinite(n): raise ValueError()
            return min(1.,max(-1.,n))
        a = [base + val(key)*size for base,key,size in zip(angles,('pitch','yaw','roll'),(31,38,34))]
        delta = np.zeros((1,21,3), np.float32)
        # LivePortrait expression space, relative to the photographed face.
        d = delta[0]
        smile = val('smile')*.78
        d[20,1] -= .010*smile
        d[14,1] -= .020*smile
        d[17,1:] += np.array([.0065,.003])*smile
        d[1,1] += .009*val('browL')
        d[2,1] -= .009*val('browR')
        for lid,cheek,corner,side in [(11,13,3,'R'),(15,16,7,'L')]:
            blink=val('blink'+side)
            d[lid,0] += val('lookX')*.009
            d[lid,1] += val('lookY')*.005 + .020*blink
            d[cheek,1] -= .006*blink + .00275*smile + .003*val('squint'+side)
            d[corner,1] -= .0035*smile + .004*val('corner'+side)
        d[20,2] -= .012*val('round')
        d[14,1] += .005*val('round')
        d[19,0] += .006*val('side')
        target = scale*(kp @ get_rotation_matrix(*a) + exp + torch.from_numpy(delta).to(DEVICE)) + shift
        def lips(ratio):
            feat = torch.cat([original.flatten(1),original.new_tensor([[lip,ratio]])],dim=1)
            return self.controls['lip'](feat).reshape_as(original)
        jaw = max(0,val('jaw'))
        if jaw > 0 or values.get('talk'):
            target += lips(min(.65, .67*jaw)) - lips(lip)
        stitch = self.controls['stitching'](torch.cat([original.flatten(1),target.flatten(1)],dim=1))
        target += stitch[:,:63].reshape_as(target)
        target[:,:,:2] += stitch[:,None,63:]
        with torch.autocast('cuda', enabled=DEVICE=='cuda',dtype=torch.float16):
            feature = self.warp(features,kp_driving=target,kp_source=original)['out']
            image = self.decode(feature)[0].permute(1,2,0)
        out = (image.float().clamp(0,1)*255).byte().cpu().numpy()
        return cv2.cvtColor(out,cv2.COLOR_RGB2BGR)


class Voice:
    def __init__(self):
        folder = ROOT/'converter'
        cfg = json.loads((folder/'config.json').read_text())
        self.data = cfg['data']
        self.model = SynthesizerTrn(len(cfg.get('symbols',[])),self.data['filter_length']//2+1,
                                    n_speakers=self.data['n_speakers'],**cfg['model'])
        weights = torch.load(folder/'checkpoint.pth',map_location='cpu',weights_only=True)['model']
        missing, _ = self.model.load_state_dict(weights,strict=False)
        del weights
        gc.collect()
        if any(k.startswith(('ref_enc.', 'enc_q.', 'flow.', 'dec.')) for k in missing):
            raise RuntimeError('Incomplete voice converter')
        self.model.eval().to(DEVICE)
        self.rate = self.data['sampling_rate']

    def spec(self, audio):
        n, hop, win = [self.data[k] for k in ('filter_length','hop_length','win_length')]
        x = torch.from_numpy(audio.copy()).to(DEVICE)[None]
        pad = (n-hop)//2
        x = torch.nn.functional.pad(x,(pad,pad),mode='reflect')
        stft = torch.stft(x,n,hop,win,torch.hann_window(win,device=DEVICE),center=False,return_complex=True)
        return (stft.abs().square()+1e-6).sqrt()

    @torch.inference_mode()
    def convert(self, src, ref):
        if not 600 < len(src) <= 22050*65 or not 22050*3 <= len(ref) <= 22050*20:
            raise ValueError('Unsupported length')
        for x in (src,ref):
            if not np.isfinite(x).all() or np.max(np.abs(x))>1.1 or np.std(x)<.002: raise ValueError()
        def encode(x):
            spec = self.spec(resample_poly(x,self.rate,22050) if self.rate!=22050 else x)
            return spec,self.model.ref_enc(spec.transpose(1,2)).unsqueeze(-1)
        spec, base = encode(src)
        _, target = encode(ref)
        lengths = torch.tensor([spec.shape[-1]],device=DEVICE)
        y = self.model.voice_conversion(spec,lengths,sid_src=base,sid_tgt=target,tau=.3)[0][0,0].cpu().numpy()
        if self.rate!=22050: y=resample_poly(y,22050,self.rate)
        if not np.isfinite(y).all() or np.std(y)<.001: raise ValueError()
        return (y*.91/max(.01,np.abs(y).max())).astype('<f4')


state_lock = threading.Lock()
animator_lock = threading.Lock()
voice_lock = threading.Lock()
host = '127.0.0.1'
port = 8798
origins = {'http://127.0.0.1:5173', 'http://127.0.0.1:5176', 'http://localhost:5173', 'http://localhost:5176'}
portraits = {}
animator = voice = None
last_error = None

def _free_caches():
    gc.collect()
    if DEVICE == 'cuda' and torch.cuda.is_available():
        try:
            torch.cuda.empty_cache()
        except Exception:
            pass

def _health_payload():
    mem = {}
    if DEVICE == 'cuda' and torch.cuda.is_available():
        try:
            mem = {
                'cudaAllocatedMb': round(torch.cuda.memory_allocated() / (1024 * 1024), 1),
                'cudaReservedMb': round(torch.cuda.memory_reserved() / (1024 * 1024), 1),
            }
        except Exception:
            mem = {}
    return {
        'ok': True,
        'device': DEVICE,
        'animatorLoaded': animator is not None,
        'voiceLoaded': voice is not None,
        'portraitCount': len(portraits),
        'lastError': last_error,
        **mem,
    }

def expire():
    removed = False
    with state_lock:
        for key in list(portraits):
            if time.monotonic() - portraits[key][0] > 45:
                del portraits[key]
                removed = True
        empty = len(portraits) == 0
    if removed and empty:
        _free_caches()

class LocalServer(ThreadingHTTPServer):
    def service_actions(self):
        removed = False
        empty = False
        if state_lock.acquire(False):
            try:
                for key in list(portraits):
                    if time.monotonic() - portraits[key][0] > 45:
                        del portraits[key]
                        removed = True
                empty = len(portraits) == 0
            finally:
                state_lock.release()
        if removed and empty:
            _free_caches()

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass

    def allowed(self):
        expected_host = f'{host}:{port}'
        return self.headers.get('Host') == expected_host and self.headers.get('Origin') in origins

    def reply(self,status,data=b'',kind='application/octet-stream'):
        self.send_response(status)
        if self.allowed():
            self.send_header('Access-Control-Allow-Origin',self.headers['Origin'])
            self.send_header('Access-Control-Allow-Headers','content-type,x-myturn,x-reference,x-lip')
            self.send_header('Access-Control-Allow-Methods','GET,POST,OPTIONS')
            self.send_header('Access-Control-Allow-Max-Age','600')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Type',kind)
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        if data:self.wfile.write(data)

    def do_OPTIONS(self):
        self.reply(204 if self.allowed() else 403)

    def do_GET(self):
        if self.path == '/health':
            if not self.allowed() and self.headers.get('Host') != f'{host}:{port}':
                return self.reply(403)
            return self.reply(200, json.dumps(_health_payload()).encode(), 'application/json')
        self.reply(404)

    def _error_json(self, status, stage, exc):
        global last_error
        info = {'stage': stage, 'errorType': type(exc).__name__, 'error': str(exc)[:240]}
        last_error = info
        return self.reply(status, json.dumps(info).encode(), 'application/json')

    def do_POST(self):
        global animator,voice,last_error
        if not self.allowed() or self.headers.get('X-MyTurn')!='1':return self.reply(403)
        stage = 'request'
        try:
            size=int(self.headers.get('Content-Length','0'))
            if not 0<=size<=8000000:return self.reply(413)
            self.connection.settimeout(12)
            data=self.rfile.read(size)
            # /ready and /health are completely lock-free so health checks never stall during voice conversion.
            if self.path=='/ready':
                return self.reply(200,DEVICE.encode())
            if self.path=='/health':
                return self.reply(200,json.dumps(_health_payload()).encode(),'application/json')
            if self.path=='/warm':
                if size: return self.reply(400)
                stage = 'animator_init'
                with animator_lock:
                    if animator is None:
                        animator = Animator()
                return self.reply(200, DEVICE.encode())
            if self.path=='/voice':
                n=int(self.headers['X-Reference'])
                if not 0<n<size//4:raise ValueError()
                pcm=np.frombuffer(data,dtype='<f4')
                with voice_lock:
                    if voice is None:
                        stage = 'voice_init'
                        voice=Voice()
                    stage = 'voice_convert'
                    result=voice.convert(pcm[n:],pcm[:n])
                last_error = None
                return self.reply(200,result.tobytes())
            expire()
            if self.path=='/portrait':
                with state_lock:
                    if len(portraits)>=6:return self.reply(429)
                image=cv2.imdecode(np.frombuffer(data,np.uint8),cv2.IMREAD_COLOR)
                if image is None or image.shape!=(512,512,3):raise ValueError()
                lip=min(.65,max(0,float(self.headers['X-Lip'])))
                with animator_lock:
                    if animator is None:
                        stage = 'animator_init'
                        animator=Animator()
                    stage = 'portrait_prepare'
                    source=animator.prepare(image,lip)
                token=secrets.token_hex(24)
                with state_lock:
                    portraits[token]=(time.monotonic(),source)
                last_error = None
                return self.reply(200,token.encode())
            payload=json.loads(data)
            key=payload['token']
            if self.path=='/release':
                with state_lock:
                    if key not in portraits:return self.reply(404)
                    del portraits[key]
                    empty = len(portraits) == 0
                if empty:
                    _free_caches()
                return self.reply(204)
            if self.path=='/frame':
                stage = 'frame_render'
                with state_lock:
                    if key not in portraits:return self.reply(404)
                    source=portraits[key][1]
                    portraits[key]=(time.monotonic(),source)
                with animator_lock:
                    image=animator.render(source,payload)
                return self.reply(200,cv2.imencode('.jpg',image,[cv2.IMWRITE_JPEG_QUALITY,93])[1].tobytes(),'image/jpeg')
            self.reply(404)
        except (ConnectionError,TimeoutError):return
        except (ValueError,KeyError,TypeError) as exc:self._error_json(400,stage,exc)
        except MemoryError as exc:
            _free_caches()
            self._error_json(507,stage,exc)
        except RuntimeError as exc:
            traceback.print_exc()
            status = 507 if 'memory' in str(exc).lower() or 'alloc' in str(exc).lower() else 500
            self._error_json(status,stage,exc)
        except Exception as exc:
            traceback.print_exc()
            self._error_json(500,stage,exc)

if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('--host',default=os.environ.get('MYTURN_AVATAR_HOST','127.0.0.1'))
    args.add_argument('--port',type=int,default=int(os.environ.get('MYTURN_AVATAR_PORT','8798')))
    args.add_argument('--ports',type=int,nargs='+',default=[5173,5176])
    parsed=args.parse_args()
    host=parsed.host
    port=parsed.port
    origins={f'http://127.0.0.1:{p}' for p in parsed.ports}|{f'http://localhost:{p}' for p in parsed.ports}
    print(f'MyTurn inference on {host}:{port} ({DEVICE})',flush=True)
    LocalServer((host,port),Handler).serve_forever()
