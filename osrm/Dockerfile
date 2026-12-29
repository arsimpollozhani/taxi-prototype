FROM osrm/osrm-backend:v5.27.1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

COPY setup.sh /usr/local/bin/osrm-setup
RUN chmod +x /usr/local/bin/osrm-setup

ENTRYPOINT ["/usr/local/bin/osrm-setup"]
