import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AvatarStyle } from '@myturn/protocol';

// A separate local window lets someone share just the character and approved
// captions through their meeting application's built-in window sharing.
export function useMeetingView(style: AvatarStyle = 'studio') {
  const current = useRef<Window | null>(null);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [line, setLine] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const [blocked, setBlocked] = useState(false);

  const clear = useCallback(() => {
    setLine('');
    setSpeaking(false);
  }, []);

  const close = useCallback(() => {
    const win = current.current;
    current.current = null;
    if (win && !win.closed) win.close();
    setTarget(null);
    setBlocked(false);
    clear();
  }, [clear]);
  useEffect(() => close, [close]);

  useEffect(() => {
    if (!current.current || current.current.closed) return;
    current.current.document.body.dataset.style = style;
  }, [style]);

  function open() {
    if (current.current && !current.current.closed) {
      current.current.focus();
      return;
    }
    const popup = window.open('', '_blank', 'popup,width=920,height=650');
    if (!popup) { setBlocked(true); return; }
    setBlocked(false);
    popup.opener = null;
    current.current = popup;
    const doc = popup.document;
    doc.title = 'MyTurn · Avatar';
    doc.documentElement.lang = 'en';
    doc.body.dataset.style = style;
    const sheet = doc.createElement('style');
    sheet.textContent = `
      html,body,main { margin:0; width:100%; height:100%; overflow:hidden; }
      body { color:#fff; background:radial-gradient(ellipse at 52% 47%,#477477,#163646 58%,#091c2d); font-family:system-ui,sans-serif; }
      body[data-style="winter"] { background:radial-gradient(ellipse at 52% 42%,#296880,#0c2c40 60%,#041725); }
      /* Keep the drawing buffer stable when an approved caption appears. */
      main { position:relative; display:grid; grid-template-rows:minmax(0,1fr); }
      .portrait { min-height:0; display:grid; place-items:center; position:relative; }
      canvas { position:absolute; inset:0; width:100%; height:100%; }
      small { position:absolute; top:3%; left:3%; font-size:clamp(12px,2.2vh,20px); color:#f6d799; font-weight:600; }
      .live-pill { position:absolute; top:3%; right:3%; padding:.28em .75em; border-radius:999px; font-size:clamp(11px,1.8vh,16px); font-weight:600; background:#0b5d49e6; color:#eafff7; }
      p { position:absolute; bottom:0; left:0; right:0; margin:0; text-align:center; font-size:clamp(16px, min(4.4vh,4.4vw),46px);
          padding:.7em 1em; line-height:1.35; overflow-wrap:anywhere; background:#041821ed; max-height:40vh; overflow:auto; }
    `;
    doc.head.appendChild(sheet);
    popup.addEventListener('pagehide', () => {
      if (current.current === popup) {
        current.current = null;
        setTarget(null);
        clear();
      }
    }, { once:true });
    setTarget(doc.body);
  }

  function render(avatar: ReactNode, voiceOn: boolean) {
    if (!target) return null;
    return createPortal(<main>
      <div className="portrait">
        {avatar}
        <small>MyTurn · Live avatar</small>
        {speaking && voiceOn && <span className="live-pill">Speaking</span>}
      </div>
      {line && <p aria-live="polite">{line}</p>}
    </main>, target);
  }

  return { active: !!target, line, setLine, speaking, setSpeaking, blocked, open, close, clear, render };
}
