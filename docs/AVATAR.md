# Studio avatar

The default Studio style loads [a local GLB](../apps/web/public/studio-head.glb) containing a clothed adult 3D character. The app animates the model in the preview, meeting window and shared stage. It uses a generic character by default. In standalone Studio, speakers can [import their own rigged GLB](INTERVIEW.md). Camera frames never supply the texture or an identity. The previous procedural Studio character covers loading and failures. Winter remains available.

## Source assets

This is a custom assembly of [MakeHuman core assets](https://static.makehumancommunity.org/about/license.html) and [CC0 asset packs](https://static.makehumancommunity.org/assets/assetpacks.html). The source graphics are available under [CC0](https://creativecommons.org/publicdomain/zero/1.0/). Credits go to the MakeHuman Community, Data Collection AB, Joel Palmius, Jonas Hauquier and Mika Suominen for Faceunits 01. The build uses mesh data and material assets only. The Studio runtime requires no MakeHuman extension.

The self-contained model is part of the project. For an optional rebuild, place these four inputs in `build/portrait/` and run `python scripts/bake-portrait.py` from the root with NumPy, OpenCV and FFmpeg available. Compare SHA-256 hashes if troubleshooting upstream changes.

| File | Input | SHA-256 |
| --- | --- | --- |
| base.obj | [MPFB base mesh](https://raw.githubusercontent.com/makehumancommunity/mpfb2/master/src/mpfb/data/3dobjs/base.obj) | `8E761E6624B8F54536409135D1636DA63B32486A90D4897F84E121D144F6FB4C` |
| man.gz | [Adult shape](https://raw.githubusercontent.com/makehumancommunity/mpfb2/master/src/mpfb/data/targets/macrodetails/caucasian-male-young.target.gz) | `FFE69537E53148EDFF2776204BA48CF3BF1F3CBC72966592C8A562AB80B07333` |
| face.zip | [Faceunits 01](https://static.makehumancommunity.org/assets/assetpacks/faceunits01.html) | `D113107BD7EB59F3AF4DF6FC0EC29BFCC593F496D0B336AEC14F086A80CE7146` |
| system.zip | [MakeHuman system assets](https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) | `B542127A8E25547C7C29C19F2D1D2ADB9A664C80396ECD694095DBC8028A0107` |

The builder exports the head, upper neck and hands with only the relevant UV regions, an upper-body suit, hair, eyes, brows, lashes, teeth and tongue. It binds those pieces to the base mesh, reflects the coordinates for selfie view and exports 51 facial targets with normal deltas. Auxiliary nodes store rest joints in GLB extras. The in-app renderer animates these joints. A generic GLB viewer displays the bind pose.

## Motion

- A MediaPipe worker tracks a single face and up to two hands. Face coefficients and motion controls feed the avatar. The private contour and close-up use the local 478-point array.
- On multicore browsers, a separate worker processes live hands. It takes a frame only after a single face has been found. It accepts one frame at a time and associates the result with the position and scale of the face on that frame. The face continues while a hand update is pending. A hand sample more than 240 ms behind the current camera frame expires. Under sustained load the tracker waits for a fresh hand sample to avoid alternating between raised and hidden hands. Switching off hands or losing the face clears outstanding results. Devices that cannot start this worker and recorded clips use the same detector in the face worker. A paused seek always takes a new sample.
- Calibration measures two seconds of rest followed by two seconds of voluntary movement. It estimates resting noise, preserves disabled regions and suggests regional gains. Reset clears the reference. Hands can be disabled separately.
- The Studio rig drives brow and lip asymmetry, eyelid closure, eye direction, jaw, smile, cheek and nose shapes. Selected speech mouth shapes override the lower face during playback. Silent camera movement retains the user's continuous control. Raw camera frames never enter the GLB.
- The sleeves follow a two-link arm solution. Each hand uses 21 tracked joints. Elbows and wrist depth are approximations. Fast occlusion, crossed hands and moving a hand close to the lens can cause visible errors.
- The Chrome benchmark uses a synthetic input and samples unique camera poses at WebGL submission. The rolling rate is the frequency of rendered tracking updates. The timing excludes physical camera acquisition, monitor scan-out and meeting software. A simulated test cannot establish performance on a particular webcam or phone.

## Local checks

Use `npm run build`, `npm run typecheck`, `npm test` and `npm run test:e2e --workspace=@myturn/e2e -- --workers=1`. The project uses the WebAssembly distribution of Rollup so Windows can build without loading its native parser. The browser suite uses installed Chrome. Keep Windows security protections enabled.
