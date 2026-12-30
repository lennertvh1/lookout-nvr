# Changes

## 1.5.0

- Settings has a new Recording section for all cameras: turn recording off completely, record all the time or only around detections, and choose how long recordings and detections are kept, up to “until the disk is full”.
- It shows how much space your choice needs, asks before a shorter period removes stored footage, and can delete all recordings.
- Every camera follows these settings, or gets its own under Devices.

## 1.4.2

- Rain, insects and noise no longer count as motion: something has to travel through the picture for about a second. In heavy rain it is followed for longer.
- Parked vehicles are remembered and no longer reported, also when rain falls in front of them or someone hides part of them. A vehicle that arrives or drives off still is.
- Light that sweeps over a wall or a wet road does not count as motion. With zones drawn, the headlights of a vehicle that passes outside them are ignored too; other motion is then reported after about five seconds.
- Temporary files are only cleared when the server itself starts.

## 1.4.1

- The picture moves along while you drag the timeline, for one camera and for several together.

## 1.4.0

- New look: new colours in light and dark, a clearer typeface, and smooth transitions. Opening a camera grows it out of its tile. Animations are off if your device asks for less motion.
- Each kind of detection has its own colour everywhere. The four colours are also distinct for people who are colour blind.
- Live: today's detections per type, cameras that always fit the screen, and a label on the picture while something is seen.
- Detections: a chart of the day per hour. Choose an hour to see only that hour.
- Playback: every camera has its own lane on the timeline. Buttons set the timeline to 10 minutes, 1, 6 or 24 hours.

## 1.3.0

- The clip window marks on its bar when there was movement and when a person, vehicle or animal was seen. Click a label to go there.
- Devices: an overview of all cameras with a settings panel beside it, including live picture, connection time and storage used.

## 1.2.0

- Playback: look back at up to nine cameras at the same moment, on one timeline.
- Alarms: rules by type, camera, zone and time, with a try-out on past detections. An existing webhook becomes an alarm by itself.
- Zones can now also ignore an area, or black it out for privacy in live video and new recordings.
- Pan, tilt, zoom and saved positions for ONVIF cameras with a motor.

## 1.1.0

- Lookout tells you when a new version is available, with what changed.
- The database is copied to a backup before a new version starts.
- Open browser tabs reload by themselves after an update.

## 1.0.0

- First version.
