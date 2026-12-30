# Lookout

A self-hosted camera recorder for your own network, in the style of UniFi Protect. It works with any camera that offers RTSP or ONVIF. Video stays on your own machine.

## What it does

- **Live**: a grid of all cameras with about one second of delay. Drag tiles to reorder them.
- **Timeline**: continuous recording. Drag to scrub, scroll to zoom, click a detection to jump to it. Speeds from 0.25× to 8×.
- **Your recording rules**: all the time, only around detections or not at all, with your own periods for recordings and detections, for all cameras or per camera.
- **Detections**: people, vehicles, animals and plain motion, each with a picture. Recognition runs locally on the processor.
- **Playback**: up to nine cameras at the same moment.
- **Zones**: draw areas where movement counts, areas to ignore, and privacy areas that are blacked out before anything is stored.
- **Alarms**: rules by type, camera, zone and time, with a browser notification or webhook.
- **Pan, tilt and zoom** with saved positions, for ONVIF cameras with a motor.
- **Recording rules** per camera: always, detections only or never, with a number of days to keep.
- **Storage**: the oldest footage is removed when the disk reaches your limit.
- **Clips**: export any period up to 3 hours as MP4.
- **Users**: administrators and viewers.

## Start with Docker

```bash
docker compose up -d
```

Open `http://<your-server>:7080` and create the administrator account straight away: until then, anyone on your network can.

## Start without Docker

You need Node.js 22.13 or newer and ffmpeg 5 or newer.

```bash
npm ci
```

```bash
npm run model
```

```bash
npm start
```

## Updates

Lookout looks for a new release twice a day and shows a dot at **Settings** when there is one. You can turn that off there. To install it, use the update button of your server software, or run:

```bash
docker compose pull && docker compose up -d
```

Recordings and settings are kept. Before a new version changes anything, the database is copied to `DATA_DIR/backups` (the last three copies stay).

To publish a release, raise `version` in `package.json`, describe it at the top of `CHANGELOG.md` and push to `main`. GitHub then runs the tests, builds the image and creates the release. A push without a new version only runs the tests.

## Add cameras

Choose **Devices → Add camera**.

- **Find on network** uses ONVIF. Turn ONVIF on in the camera first.
- **Stream address** takes an RTSP address. Give a low resolution preview stream too if the camera has one: detection and the live grid then use far less processor time.
- **Demo camera** adds a drawn scene, to try things out.

UniFi cameras that are managed by Protect have no ONVIF. Turn on RTSPS in the camera's settings in Protect and paste that address.

If H.265 video does not play in your browser, turn on **Convert to H.264** for that camera, or set the camera itself to H.264.

Privacy zones make Lookout convert the video of that camera, which takes much more processor time. A camera's own privacy mask, if it has one, does the same without that cost.

## Home Assistant

Make an automation with a webhook trigger, and enter `http://<home-assistant>:8123/api/webhook/<id>` in an alarm under **Alarms**. The message looks like this:

```json
{ "alarm": "Person at the gate", "eventId": 12, "type": "person", "camera": "Driveway", "cameraId": 1, "start": "2026-01-01T12:00:00.000Z", "zones": ["Gate"], "path": "/#/camera/1?t=1767268800000" }
```

## Access from outside

Do not forward port 7080 to the internet. Use a VPN, or a reverse proxy with HTTPS that passes WebSockets and sets `X-Forwarded-Proto`. Browser notifications also need HTTPS.

## Settings by environment variable

| Name | Default | Meaning |
| --- | --- | --- |
| `PORT` | `7080` | Web port |
| `DATA_DIR` | `./data` | Database, pictures, recordings |
| `RECORDINGS_DIR` | `DATA_DIR/recordings` | Video files |
| `FFMPEG_HWACCEL` | none | ffmpeg hardware decoder, such as `vaapi` or `cuda` |
| `MODEL_PATH` | `./models/yolox_tiny.onnx` | Recognition model |

Camera passwords are stored in `DATA_DIR/lookout.db`, so keep that folder private.

## Tests

```bash
npm test
```

## Credits

Object recognition uses [YOLOX-Tiny](https://github.com/Megvii-BaseDetection/YOLOX) (Apache-2.0). Lookout is not connected to Ubiquiti.
