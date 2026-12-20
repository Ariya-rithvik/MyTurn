# MyTurn · Build the private Studio panels

You own the visual interface for a communication aid. Implement the two panels in this kit and return working React code. A separate developer owns the avatar, tracking engine and app integration. This kit works independently. No access to the main project is needed.

## Get started

1. Read `dashboard/contract.ts`. Keep its types, the two file names and the named exports unchanged. The parent component supplies every measurement and callback.
2. Open `current-studio.png` in the ZIP for context. The right column below the tabs is your area. In the repository the same image is at `../previews/live-avatar.png`.
3. From this kit's directory use Node 22 or 24 and npm. Run `npm install` only in a fresh standalone copy. In the existing workspace use the installed dependencies. Run `npm run dev` and open http://127.0.0.1:5197. Pick a scene, panel width and tool. The preview uses synthetic data. The two starter panels are intentionally incomplete.
4. Edit only `dashboard/`, excluding the frozen `contract.ts`. Add local helpers, tests and scoped CSS there. Import CSS from the components. Use React 18, strict TypeScript, CSS, SVG and optionally lucide-react. Use relative imports ending in `.js` for TypeScript modules. Keep preview and fixture imports out of production components.

## 1 · ObservationPanel.tsx

Design one compact, dark instrument panel. Use the existing navy background, mint for movement, amber for audio, high contrast text and aligned numbers. Keep the current movement and close-up prominent. The visual reference is [the interview Short](https://youtube.com/shorts/cod11WvqaoQ). Create an original layout and use only supplied content.

- Show the source, tracking status, paused state, face map, point count and turn, nod and tilt in degrees. At full tracking the count reads **478 points**. While warming up, show **Measuring blinks/min…**. A measured zero is valid.
- Render the supplied closeup and label the active region. Offer **Auto**, **Brows**, **Eyes**, **Mouth**, **Head** and **Off** using `onFocus` and `aria-pressed`. The parent selects the region in Auto. Never interpret movement or crop footage. Hide unavailable visuals immediately.
- Draw the recent motion and audio levels as two labeled SVG traces. Preserve gaps. Include a text alternative. Show pitch bands only when supplied and meaningful, for example **mid tone**. Omit audio readings when audio is absent.
- Show current cues and a newest-first, timestamped log. **Clear** calls `onClearLog`. Log entries have no frames or seek controls. Preserve `data-testid` values `observable-cues-row`, `observable-cue-log` and `vocal-cue-bar`. Remove empty log and unavailable audio elements from the DOM.
- Show eight labeled native meters by default. **All 51 signals** replaces the eight with 51. **Show overview** returns to eight. Explain that levels precede adjustments. Use observable terms without judgments about truth, emotion or intent.

## 2 · AdjustmentPanel.tsx

- Render five controlled, labeled range inputs with values from 0 to 200%, step 5. Use **Head movement**, **Eyelids and gaze**, **Brows**, **Cheeks and nose** and **Lips and jaw**. Preserve zero. Add **Eye direction** and **Hands** checkboxes. Each change calls `update` with a complete new tuning object, preserving unrelated settings.
- Show the supplied input and avatar output side by side for each region when available. Never calculate or invent the comparison. Explain that changes affect the avatar when shared.
- Wire **Set resting face**, **Hold still…**, **Recalibrate** and **Reset** to parent state. Disable calibration when tracking is unavailable or calibration is active. Reset stays available. The workbench can simulate completion.

## Return package

Use keyboard-accessible controls, visible focus, reduced motion and readable text. Avoid announcements on every frame. Check 280, 320, 456 and 620 pixel panel widths, including long labels. No horizontal scrolling. Handle all nine scenes. No camera, microphone, networking, browser storage, analytics, new packages, global CSS or changes to the parent app.

Add interaction tests inside `dashboard/` for focus selection, missing data, signal expansion, clear, zero gain, independent switches and calibration. Run `npm run typecheck`, `npm test` and `npm run build` here. The existing nine smoke tests alone are insufficient.

Return **dashboard/** with unchanged contract, source, CSS and tests. Include narrow and wide screenshots of both panels, test results and any limitations separately. Exclude node_modules, dist and the preview harness. If your environment cannot run a check, identify the missing check. Do not publish or deploy.
