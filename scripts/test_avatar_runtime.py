"""Exercise the actual HTTP pipeline with repository fixtures and no user media."""
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from pathlib import Path
from time import perf_counter
import json
import numpy as np
import cv2
import soundfile as sf

out = Path('build/avatar-check')
out.mkdir(parents=True,exist_ok=True)
def post(route,data=b'',**headers):
    headers={'Origin':'http://127.0.0.1:5176','X-MyTurn':'1',**headers}
    if isinstance(data,dict): data=json.dumps(data).encode()
    req=Request('http://127.0.0.1:8798/'+route,data,headers)
    with urlopen(req,timeout=120) as response:return response.read()

print('Device',post('ready'),flush=True)
try:post('ready',Origin='https://example.com')
except HTTPError as e:assert e.code==403
else:raise AssertionError('External origin accepted')
portrait=cv2.imread('tests/e2e/fixtures/guest.png')
h,w=portrait.shape[:2]
x=(w-min(w,h))//2
image=cv2.resize(portrait[:,x:x+min(w,h)],(512,512))
token=post('portrait',cv2.imencode('.jpg',image)[1].tobytes(),**{'X-Lip':'0.10'}).decode()
frames=[]
for i,controls in enumerate([{},dict(jaw=.6,talk=True),dict(browL=.12,browR=.12),
                            dict(smile=.7,blinkL=.8,blinkR=.8),{},{}]):
    start=perf_counter()
    jpg=post('frame',dict(token=token,**controls))
    (out/f'frame-{i}.jpg').write_bytes(jpg)
    frame=cv2.imdecode(np.frombuffer(jpg,np.uint8),cv2.IMREAD_COLOR)
    assert frame.shape==(512,512,3) and frame.std()>5
    frames.append(frame)
    print('frame',i,round((perf_counter()-start)*1000),'ms',cv2.absdiff(frame,frames[0]).mean(),flush=True)
assert all(cv2.absdiff(im,frames[0]).mean()>.01 for im in frames[1:4])
post('release',dict(token=token))
try:post('frame',dict(token=token))
except HTTPError as e:assert e.code==404
else:raise AssertionError('Released portrait still active')
src,sr=sf.read('docs/previews/MyTurn-English.wav',dtype='float32')
ref,rr=sf.read('docs/previews/MyTurn-Tamil.wav',dtype='float32')
assert sr==rr==22050
audio=np.frombuffer(post('voice',ref.tobytes()+src.tobytes(),**{'X-Reference':str(len(ref))}),dtype='<f4')
assert abs(len(audio)-len(src))<1024 and np.std(audio)>.002 and np.isfinite(audio).all()
assert not np.allclose(audio[:10000],src[:10000])
sf.write(out/'voice.wav',audio,sr)
print('Converted synthetic voice',len(audio)/sr,flush=True)
