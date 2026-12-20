# MyTurn Desktop Shell (Optional)

Standalone Electron wrapper that keeps MyTurn accessible as a floating mini-bar and registers **OS-level global hotkeys (`Alt+1`–`Alt+9`, `F9`)** that work even when Zoom, Google Meet, or Microsoft Teams is maximized in the foreground.

## Run Locally
Start the web Control Deck and Media Hub first, then:
```powershell
cd apps/desktop
npm install
npm start
```
Set `MYTURN_STUDIO_URL` if running on a port other than `http://127.0.0.1:5173/?mirror=1`.

> Note: Kept separate from root npm workspaces so CI and web builds never download Electron unless you opt in.
