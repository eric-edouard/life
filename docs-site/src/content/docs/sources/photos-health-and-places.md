---
title: Photos, health and places
description: Reading Apple Photos metadata and local descriptions, syncing sleep and workouts and recording places.
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/health/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/location/**
  - apps/ios/Life/Health/AppleHealth*.swift
  - apps/ios/Life/Pendant/LocationRecorder.swift
  - apps/server/src/host/watcher/describe-photos.ts
  - apps/server/src/sources/health/**
  - apps/server/src/sources/photos/**
  - apps/voice-server/src/phone/location.ts
  - prompts/photo-description.v*.md
---

Life reads photo metadata and writes photo descriptions locally on a Mac, syncs sleep and workouts from Apple Health or Android Health Connect, and records places from your phone.

## Photos

- Works on Mac, or from a second Mac to your main Mac or Windows PC.
- Reads dates, places, scenes, recognized text and named people directly from Apple Photos.
- Skips trashed photos, hidden photos, screenshots and unselected burst frames.
- Generates short text descriptions locally on your Mac so raw photos do not leave your computer.

## Sleep and workouts

- iPhone: reads sleep stages and workouts from Apple Health. Life does not write to Apple Health.
- Android: reads sleep, workouts and active calories from Health Connect.
- Life does not read heart rate or step counts.

## Places

- While your pendant is not paused, your phone records a GPS fix about every 5 minutes (within 100 meters accuracy) and uploads it to your computer.
- Pausing the pendant stops these fixes. On iPhone, Life still records the visits iOS reports. To stop both, remove Life's Location permission.
- iPhone also records iOS place visits and asks Apple Maps for place names. Android records the 5-minute fixes only.

## Privacy and security

- Reads: Photo metadata and local descriptions, sleep and workout records, and GPS fixes (plus iOS visits).
- Stored: Descriptions, health records and location history stay on your computer. Pending uploads stay in phone app storage. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Raw photos stay on your Mac; a second Mac sends only metadata and text descriptions over an encrypted link. On iPhone, coordinates go to Apple Maps for place names. Your AI provider receives text summaries for answers.
- Who approves: You grant **Full Disk Access** on Mac for Photos, and Apple Health, Health Connect and Location permissions on your phone.
- Turn it off: Turn off sources in **Settings**, **Privacy**, **Data sources**, or remove OS permissions.
- Limits: Background place recording needs background location permission on your phone. Pending uploads on Android are readable in app storage.

Next: [Screen Time and screen words](screen-time-and-screen-words.md).
