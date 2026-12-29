# The upstream image is Debian stretch based, so point apt at the Debian archive.
FROM osrm/osrm-backend@sha256:af5d4a83fb90086a43b1ae2ca22872e6768766ad5fcbb07a29ff90ec644ee409

RUN sed -i \
      -e 's|http://deb.debian.org/debian stretch main|http://archive.debian.org/debian stretch main|' \
      -e 's|http://security.debian.org/debian-security stretch/updates main|http://archive.debian.org/debian-security stretch/updates main|' \
      -e '/stretch-updates/d' \
      /etc/apt/sources.list \
    && apt-get -o Acquire::Check-Valid-Until=false update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

COPY setup.sh /usr/local/bin/osrm-setup
RUN chmod +x /usr/local/bin/osrm-setup

ENTRYPOINT ["/usr/local/bin/osrm-setup"]
