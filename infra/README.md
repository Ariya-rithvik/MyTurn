# MyTurn AWS Deployment & Teardown Guide

> On December 20, 2026, we verified the deployed `myturn-winter-hacks` stack in Mumbai (`ap-south-1`) with a local web frontend. Two browser sessions completed a live room and Polly playback test. [Demo and results](../docs/WINTER_HACKS.md). Amplify hosting is optional and was not part of that test.

## Prerequisites
1. Verified AWS account and credentials (`aws sts get-caller-identity`).
2. AWS lists [Kajal and Mumbai for neural speech](https://docs.aws.amazon.com/polly/latest/dg/neural-voices.html) and [Node.js 24 for Lambda](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html). Verify both audio and timing output in the target account. Each approved avatar preparation makes two Polly requests.
3. Budget alert configured in AWS Billing before deploying.

## Backend Build & Deploy (SAM)
1. Build protocol, TypeScript API, and bundled Lambda handlers (`services/api/dist/lambda/*.mjs`):
   ```bash
   npm ci
   npm run build
   ```
2. Deploy with SAM:
   ```bash
   cd infra
   sam build
   sam deploy --guided --region ap-south-1 --capabilities CAPABILITY_IAM
   ```
   Pass `AllowedOrigin` set to your exact Amplify app URL (never `*` in production).

## Frontend Deploy (AWS Amplify Hosting)
1. Connect repository in Amplify Console using `infra/amplify.yml`.
2. Set Amplify environment variables:
   - `VITE_TRANSPORT_MODE=aws`
   - `VITE_API_BASE_URL=<HttpApiUrl output from SAM>`
   - `VITE_WS_URL=<WebSocketUrl output from SAM>`
3. Configure an Amplify rewrite from /join to /index.html with status 200. Test opening the invite in a fresh browser directly.
4. Never place AWS IAM keys or secrets in `VITE_*` variables.

## Smoke Test
1. Open deployed `/` on laptop, start toast, enable sound.
2. Scan QR or open `/join#invite=...` on two phones (mobile cellular + Wi-Fi).
3. Verify `GET /snapshot` and `POST /commands` work over HTTPS and Polly returns `source: "aws-polly"` MP3 + viseme marks.

## Teardown
Delete all provisioned resources immediately after demo/judging:
```bash
sam delete --stack-name <your-stack-name> --region ap-south-1
```
Then delete the Amplify app from the AWS Amplify Console.
