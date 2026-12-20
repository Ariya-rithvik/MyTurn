# MyTurn | A winter toast at your own pace

At a holiday gathering, the microphone often moves on before someone who stammers has finished speaking. MyTurn gives the speaker time to choose their words and decide when the room hears them.

In Studio, a speaker can type or try a short supported sign or mouth movement, correct the suggested words and confirm the message before playback. Recognition is experimental and limited to supported vocabulary. The separate shared room experience lets guests prepare a toast and a host coordinate playback for the group.

## Where AWS fits

The [SAM template](../infra/template.yaml) defines HTTP and WebSocket APIs, two Lambda functions and a DynamoDB table for temporary room state. In cloud mode, Amazon Polly can provide audio and mouth timing for approved toasts. Studio's local recognition and optional Tavus rendering are separate from this room backend.

With Node.js 24 and AWS SAM CLI installed, run from the project root:

```sh
npm ci
npm run check:aws
```

The check validates the SAM template, builds both packages and invokes their handlers in Node. It creates a synthetic winter room, checks the expiry field, rejects a wrong invite, previews the room with the correct invite and exercises WebSocket connect and disconnect events. The AWS SDK sends DynamoDB requests to an in-memory loopback test server. No AWS account, camera, private recording or Tavus session is required.

This verifies local handlers only. Deployed permissions, live API Gateway delivery, DynamoDB cleanup and Polly speech still need a cloud test. See the [deployment and teardown guide](../infra/README.md).

## Two-minute demo

1. **0:00–0:20** Explain why giving a toast under time pressure can be difficult.
2. **0:20–1:00** Show a supported cue in Studio, edit the suggestion and confirm a short greeting. Use local playback.
3. **1:00–1:30** Show the separate guest and stage views of a local winter toast room.
4. **1:30–2:00** Show the SAM template and completed check. Explain which AWS services are simulated or disabled. Close with the speaker choosing when to speak.

## Project history

The initial toast room and AWS foundation have commits dated December 16, before the December 17 event start. The accessibility Studio work and local AWS verification were committed during the event window. Please review the repository history when assessing eligibility.
