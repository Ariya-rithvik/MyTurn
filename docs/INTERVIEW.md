# Using MyTurn in an interview

For optional GPU rendering and voice conversion on new English sentences, see [LivePortrait and OpenVoice](LOCAL_AVATAR.md).

## English photo avatar

1. Open Studio and select **Speak → My photo avatar**. Use a clear, front-facing portrait with relaxed closed lips. Alternatively, choose **Start camera**, wait for a single face to be tracked then return to **Speak → My photo avatar → Use camera snapshot**. Check the background because parts of it may be visible.
2. Type a short answer and press **Preview**. English uses a local neural voice by default. Initial loading and speech synthesis take time. You can select an installed voice under **Voice and microphone settings**. For hands-free use, set up the portrait first, then enter **Eye typing**.
3. Use **Open avatar window** and share that window with computer audio. Verify what the other person sees and hears in a practice call. Tell them you are using an animated portrait and synthesized speech. The meeting app may need separate audio routing.
4. Close the avatar window before changing or removing the portrait. **Remove portrait** returns to the previous character. Stopping camera access alone leaves the selected still portrait in place.

The portrait stays in the current browser session. It uses local face landmarks and a shader to approximate blinks, eyebrows, smiles, head motion and lip shapes. The source image limits what can be shown. Large turns, glasses, open mouths and facial occlusions can cause distortion. The synthetic voice does not imitate your own voice.

### Speaking with your actual recorded voice

1. Write one phrase in the draft, then open **Speak → My recorded voice**. Use **Record my phrase** and **Finish recording**, or import an existing recording of yourself. Allow microphone access only if you want to record. A helper can set this up using recordings you provide.
2. Press **Preview** to check the recording against the text before sharing. MyTurn cannot verify that the words in a clip match its label. Reuse a line by selecting it in the list. A matching draft shows **My recorded voice**. Capitalization and punctuation matter. Extra spaces are ignored.
3. For eye control, start with an empty draft. Choose **Tools / Speak → Edit / Pictures → More / My voice → My voice**. Choose the line, then **Tools / Speak → Review → Confirm speech**. Selecting a phrase alone does not play it.
4. Use **Remove recording** to delete a phrase. Keep your originals. The session holds up to 12 clips, each under 16 MB and at most 60 seconds. Reloading, hiding the Studio tab or resetting Studio clears them. Keep Studio visible during a call.

Clips play at their original speed. The selected speech engine handles other sentences. Personal recordings do not train a voice model. The photo avatar estimates mouth motion from sound level and frequency changes. Local synthesized speech also supplies phoneme cues. Check timing and audio routing in a test call, especially with wireless headphones.

### English voice assets

The [Piper LJSpeech medium model and configuration](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/ljspeech/medium) are stored in apps/web/public as english.onnx and english.onnx.json. The model card identifies the LJSpeech dataset as public domain. Model SHA-256 is 6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22. Browser inference uses ONNX Runtime Web and eSpeak NG for pronunciation. Speech animation uses estimated phoneme timings scaled to the generated audio.

For gaze selection, switch scanning and Tamil speech, see [Eye access / கண்களால் தட்டச்சு](EYE_ACCESS.md).

The speaker supplies every answer. You can type freely and teach a short mouth movement to recall words you wrote. The app does not generate answers or transcribe arbitrary silent speech.

## Before the call

1. Run `npm run dev` in the project folder. In Chrome, open the printed web address with `/?mirror=1` at the end. Keep Studio visible while using the avatar. Hiding the tab ends the session and clears drafts.
2. In **Speak → My 3D likeness**, optionally import a personal GLB you own. Preview the character before opening the meeting window. Use the built-in model if needed.
3. Choose **Start camera**. Only one face should be visible. Under **Adjust**, choose **Set resting face**, relax for two seconds, then move comfortably for two seconds. Tune movement strength and switch hands or gaze off as desired.
4. Return to **Speak**. Choose a local voice and speed under **Voice and microphone settings**. Preview an answer before sharing audio. Voice availability depends on the device. Muting the voice leaves caption delivery available.

## Teach a silent cue

Type a phrase such as “I would like a little more time.” Expand **My silent cues**, choose **Teach draft**, start at rest, silently make a distinctive movement and choose **Finish cue** within ten seconds. Use **Clear draft** before practicing a recall. Teach up to twelve distinct phrases. Teaching the same text again replaces its example.

Choose **Match a cue**, repeat the movement and choose **Finish cue**. The matcher compares eight movement signals over time, allowing for changes of pace. It can make mistakes or give no match. Tap a proposed phrase to append it to the draft. Review and edit it. No match starts speech. **Forget cues** or stopping the camera removes the examples. Keep typed answers available as a backup.

## During the call

Tell participants that you are using an assistive avatar and device speech. Choose **Open avatar window**. Use the meeting app’s window sharing to show only that window. Check computer audio sharing separately with a trusted listener. A private preview can still be audible when system audio is shared. No virtual microphone or camera driver is installed.

Type up to 1,200 characters in Studio. Shift + Enter starts a new line. Enter previews locally. Choose **Speak and caption** or **Show caption** to present the reviewed answer. Short answers are easiest to read. Use **Stop** to interrupt playback and **Clear caption** to remove the line. Clearing the draft alone leaves the approved caption visible.

## Personal model requirements

Use a trusted, self-contained binary glTF 2 model up to 32 MB with embedded images and named ARKit facial shapes. At minimum, include `jawOpen`, `eyeBlinkLeft`, `eyeBlinkRight`, `mouthSmileLeft` and `mouthSmileRight`. A compatible head and neck skeleton is needed for head turns. Bone conventions and model proportions vary. Imported models have more limited wrist and finger motion than the bundled rig. Check framing, eyes, head turns and speech in the preview. Close the avatar window and select **Remove personal model** to return to the default character.

This is a local file import. It cannot reconstruct a person's face from a selfie or duplicate their voice. No personal model is included. The group toast continues to use its bundled characters.
