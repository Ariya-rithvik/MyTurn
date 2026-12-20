# MyTurn Studio demo

[Play the local video](previews/MyTurn-Studio.mp4) · [English captions](previews/MyTurn-Studio.srt) · [Verification report](PROOF_AND_DEMO.md)

The 55.8-second demo shows a scripted example of someone who wants time to finish a thought. It was captured in Chrome with a synthetic camera stream and a local server. The speaker is fictional. The first-person narration illustrates a possible use, without claiming a user study.

## Suggested submission wording

> MyTurn helps people take part when speaking is difficult. A local vision model follows the speaker’s face, head and hand gestures. The speaker can amplify small movements, edit a private draft and choose when the avatar shows or speaks a line. A separate window keeps the draft and camera view out of the presentation. In a group toast, a guest can reserve a turn and share the avatar when invited.

## AI disclosure

> I used Codex to help build and test MyTurn and prepare this demonstration. The demo uses MediaPipe for on-device tracking, Three.js for the 3D character and installed device voices. The camera input is synthetic. MyTurn has no runtime dependency on Codex or a paid OpenAI API.

## What the recording shows

| Start | Scene | Evidence |
| --- | --- | --- |
| 00:00 | Private preview | A quick phrase and a manual expression work with the camera off. |
| 00:07 | Tracking | A tilted synthetic portrait drives a smile, a head tilt and two distinct hand poses. |
| 00:15 | Face map | The speaker pins the eyes and mouth on the private contour. |
| 00:23 | Adjustments | The speaker changes the strength of head movement and resets it. |
| 00:30 | Private draft | The scripted sentence is typed in Studio. The recording checks that it is absent from the avatar window. |
| 00:38 | Avatar window | The speaker selects **Speak and caption**. The app animates the approved sentence. |
| 00:44 | Group toast | A separate guest session has reserved the turn and shared the avatar on the local stage. |
| 00:51 | End title | The credits disclose the source of the video and audio. |

The edit shortens the wait for the installed voice to start. The audio track uses local Windows speech rendered to files, including the avatar line. It is not a recording of a meeting or a microphone. The browser tests separately check device speech events, visible mouth movements and the caption. A real meeting requires sharing the separate window and configuring audio in the calling application.

The small mouth-pattern phrase list only suggests editable text. The recorded sentence was typed. No silent dictation, deception detection, identity cloning, live cloud analysis or AWS deployment is demonstrated. The demo is saved locally. It has not been uploaded or entered into a competition.
