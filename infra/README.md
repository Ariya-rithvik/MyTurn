# MyTurn AWS Deployment & Teardown Guide

> Status: Prepared for `ap-south-1` (Mumbai) with `nodejs24.x` Lambdas, Polly `Kajal` (`en-IN`, `neural`), DynamoDB TTL, API Gateway HTTP + WebSocket APIs, and Amplify Hosting. **Not deployed or provisioned in this environment.**

## Prerequisites
1. Verified AWS account and credentials (`aws sts get-caller-identity`).
2. Target region `ap-south-1` (verified support for Amazon Polly `Kajal` neural engine with viseme speech marks).
3. Budget alert configured in AWS Billing before deploying.

## Backend Build & Deploy (SAM)
1. Build protocol and bundle Lambdas:
   ```bash
   npm ci
   npm run build --workspace=@myturn/protocol
   npm run build --workspace=@myturn/api
   ```
   > Note: Because `@myturn/api` uses workspace dependency `@myturn/protocol`, bundle `services/api/src/lambdaHttp.ts` and `services/api/src/lambdaWs.ts` with `esbuild` (excluding `@aws-sdk/*` which is provided or bundled as preferred) into `services/api/dist` before running `sam deploy`.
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
3. Never place AWS IAM keys or secrets in `VITE_*` variables.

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
