# MyTurn · Your words, your pace

[Full demo with English captions · 1:52](https://github.com/Ariya-rithvik/MyTurn/raw/refs/heads/main/docs/previews/MyTurn-Live-AWS.mp4) · [Subtitle file](previews/MyTurn-Live-AWS.srt)

## The problem

Giving a Christmas toast should feel like joining the celebration. For someone who stammers, even a short introduction can become a race against the next speaker. MyTurn lets people keep their turn and decide exactly what others hear.

## What we built

Studio offers three ways to prepare a message. Type it, mouth a short English phrase or use gestures and individual American Sign Language signs. Suggestions go into a private review process. The speaker can correct or discard them before confirming speech.

A person can sign to their own camera and share only the speaking avatar window with sound. The audience sees a face delivering the approved words while the original camera view and hand movements stay outside the shared window. Experimental expression controls mirror blinks, smiles and eyebrow movements. The video uses a stock Tavus face. Local rehearsal also supports a personal portrait.

For a winter gathering, the shared Christmas stage gives guests a place in the queue. They can ask for time, speak themselves, show text, pass or let an animated star deliver one approved line.

## What the video shows

| Time | Demonstration |
| --- | --- |
| 0:00–0:28 | Introduction, avatar speech and expression sensitivity |
| 0:28–0:41 | An imperfect English lip-reading suggestion |
| 0:41–1:19 | Gesture shortcuts, individual signs, word review and Tavus playback |
| 1:19–1:34 | Live AWS room, guest turn and approval |
| 1:34–1:52 | Amazon Polly speech, animated star and AWS architecture |

## Live AWS verification

On December 20, 2026 we verified the AWS SAM stack `myturn-winter-hacks` in Mumbai (`ap-south-1`). The frontend ran locally at `http://127.0.0.1:5173/`. Two Chrome sessions connected to the deployed HTTP and WebSocket APIs. CloudFormation reported both Lambda functions and the DynamoDB table created successfully.

API Gateway and Lambda handled room creation, joining and turn updates. DynamoDB stores temporary room state with TTL. One test guest, Asha, approved the following line.

> This winter, thank you for giving everyone time to speak. Merry Christmas, my friends!

Amazon Polly returned 5.66 seconds of Kajal audio and 62 viseme marks. The stage displayed the words and the browser test observed six distinct mouth poses. These counts describe this one line. Studio uses separate local recognition and optional Tavus rendering.

The [SAM template](../infra/template.yaml) and [deployment guide](../infra/README.md) describe the cloud setup. The separate `npm run check:aws` command tests packaged handlers locally with simulated DynamoDB and Polly disabled.

## Limits and next steps

In informal attempts the creator saw roughly one or two correct lip-reading guesses out of five. We have not established an accuracy rate. We plan to measure performance with consenting users across different lighting and movement patterns, improve personalized cues and test continuous signing. Isolated signs do not capture full ASL grammar. We also want to validate personal likeness, accessible controls and audio routing in real meetings with people who use these features.

## Project history

The initial toast room and AWS foundation have commits dated December 16, before the December 17 opening. Accessibility Studio work, live deployment and verification followed during the event window. We disclose this history for the organizers to assess eligibility. Codex and Antigravity assisted development.
