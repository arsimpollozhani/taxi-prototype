#!/bin/sh
set -eu

DATA_DIR=/data
PBF="$DATA_DIR/macedonia-latest.osm.pbf"
GRAPH="$DATA_DIR/macedonia-latest.osrm"
READY="$DATA_DIR/.osrm-ready"
URL="https://download.geofabrik.de/europe/macedonia-latest.osm.pbf"

if [ ! -f "$READY" ]; then
  echo "OSRM graph missing; downloading and preprocessing North Macedonia..."
  rm -f "$READY"
  find "$DATA_DIR" -maxdepth 1 -type f \
    \( -name 'macedonia-latest.osm.pbf*' -o -name 'macedonia-latest.osrm*' \) \
    -delete

  curl -fL --retry 3 --retry-delay 5 -o "$PBF.part" "$URL"
  mv "$PBF.part" "$PBF"

  osrm-extract -p /opt/car.lua "$PBF"
  osrm-partition "$GRAPH"
  osrm-customize "$GRAPH"
  touch "$READY"
  echo "OSRM graph ready."
fi

exec osrm-routed --algorithm mld "$GRAPH"
