import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/dm-sans';
import { ObservationPanel } from './dashboard/ObservationPanel.js';
import { AdjustmentPanel } from './dashboard/AdjustmentPanel.js';
import type { Focus } from './dashboard/contract.js';
import { cases, defaults, example, type Scene } from './fixtures.js';

function Workbench() {
  const [scene, setScene] = useState<Scene>('Live with audio');
  const [width, setWidth] = useState(456);
  const [panel, setPanel] = useState('Face map');
  return <main style={{fontFamily:'"DM Sans Variable", sans-serif',color:'#f3f7ff',padding:'16px 10px'}}>
    <header style={{maxWidth:720,margin:'0 auto 16px'}}>
      <strong>MyTurn · UI workbench</strong>
      <p style={{color:'#9cc7d9'}}>Synthetic data only. No devices connected.</p>
      <div style={{display:'flex',flexWrap:'wrap',gap:12}}>
        <label>Scene <select value={scene} onChange={event => setScene(event.target.value as Scene)}>
          {cases.map(c => <option key={c}>{c}</option>)}
        </select></label>
        <label>Panel width <select value={width} onChange={event => setWidth(Number(event.target.value))}>
          {[280,320,456,620].map(n => <option key={n} value={n}>{n}px</option>)}
        </select></label>
        <label>Tool <select value={panel} onChange={event => setPanel(event.target.value)}>
          <option>Face map</option><option>Adjust</option>
        </select></label>
      </div>
    </header>
    <div style={{maxWidth:width,margin:'auto',background:'#092336',outline:'1px solid #254960'}}>
      <SceneView key={scene} scene={scene} panel={panel}/>
    </div>
  </main>;
}

function SceneView({scene,panel}: {scene:Scene;panel:string}) {
  const [tuning,setTuning] = useState(defaults);
  const [focus,setFocus] = useState<Focus>('auto');
  const [cleared,setCleared] = useState(false);
  const [calibrated,setCalibrated] = useState(false);
  const [calibrating,setCalibrating] = useState(false);
  const {observation,adjustment} = example(scene,focus,tuning);
  if (panel === 'Face map') return <ObservationPanel {...observation} onFocus={setFocus}
    log={cleared ? [] : observation.log} onClearLog={() => setCleared(true)}/>;
  return <>
    <AdjustmentPanel {...adjustment} update={setTuning} calibrated={calibrated} calibrating={calibrating}
      calibrate={() => setCalibrating(true)}
      reset={() => {setTuning(defaults);setCalibrated(false);setCalibrating(false);}}/>
    {calibrating && <button type="button" onClick={() => {
      setCalibrating(false);setCalibrated(true);
    }}>Simulate calibration complete</button>}
  </>;
}

createRoot(document.getElementById('root')!).render(<Workbench/>);
