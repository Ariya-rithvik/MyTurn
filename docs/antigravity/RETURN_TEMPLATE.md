# MyTurn implementation results

Copy to `docs/antigravity/RESULTS.md`. Replace the prompts with evidence. Do not include real media, personal utterances, machine identifiers, credentials or access tokens.

## One paragraph for the owner

Describe what the user can now do in English, which output they can trust, and whether a real call is still blocked. Be explicit if the answer is “use only the private demo”.

## Release decision

| Path | Status | Evidence and limitations |
| --- | --- | --- |
| Private typed / eye-driven speech | Pending | |
| Private trial lifecycle | Pending | |
| Public audio isolation and Stop | Pending | |
| Selected camera or avatar output | Pending | |
| Voice Bank and desktop shortcuts | Pending | |
| LivePortrait, small brow and smile | Pending | |
| Standard speech timing and lip closure | Pending | |
| Personal voice conversion | Pending | |
| Silent cues / unrestricted lip reading | Pending | |
| Speech smoothing / incoming captions | Pending | |
| Signing / hidden hands | Pending | |
| Storage, erase and offline behavior | Pending | |
| Virtual device receiver | Pending | |
| Physical call and human trial | Pending | |

Use specific labels such as passed with synthetic fixtures, measured locally, implemented but untested, hardware pending, model missing, failed or deferred. Separate independent functions in a row if needed.

## Reproduce

- Current branch and revision, changed and new files including untracked work
- Exact working launch, stop and test commands and correct localhost URLs
- Dependencies actually used, model sources and verified usage conditions, no credentials
- Which installation steps were intentionally skipped
- The exact route that carries the approved speech and video to the receiver
- Fallback behavior on device or model failure

## Results

Record counts of pass, fail and skip for every suite including desktop and end-to-end. Map P01–R01 in [the checklist](ACCEPTANCE.md) to test names, failures and skipped conditions. Include the public audio request count for Preview before and after the fix and the hidden-trial active track count. Explain each changed test.

| Measurement | Test conditions and run count | Before | After including median and p95 | Interpretation |
| --- | --- | --- | --- | --- |
| Public outputs on private rehearsal | | | | |
| First audio, saved phrase | | | | |
| First audio, synthesized line | | | | |
| Cancellation to silence | | | | |
| Receiver FPS, dropped and repeated frames | | | | |
| Signed audio-video skew and drift | | | | |
| Quiet brow, smile, jaw and rest jitter | | | | |
| Cold start, RAM, committed memory and GPU peak | | | | |
| Personal voice model availability and latency | | | | |
| Unapproved frames in protected view | | | | |

## Return to Codex

List the three most consequential open issues, each with one reproducible case, relevant file and next action. State exactly what still requires a device, permission or human feedback. Leave the code in the shared folder. No broad archive, external upload or commit is required.
