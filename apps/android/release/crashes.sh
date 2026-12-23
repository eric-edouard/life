#!/usr/bin/env bash
# The lines of a phone's log (`adb logcat -d`, on stdin) that say Life crashed, and never another app's.
#   crashes.sh <pid>
# Android writes a crash as the app's process or as another that names it whole; column 3 is the process.
exec awk -v pid="$1" '
  $3 == pid && /FATAL EXCEPTION|Fatal signal|UnsatisfiedLinkError/ { print; next }
  /Process: com\.ericedouard\.life,|>>> com\.ericedouard\.life <<</
'
