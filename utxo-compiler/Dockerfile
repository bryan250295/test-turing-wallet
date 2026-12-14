FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

RUN apt-get update \
    && apt-get install -y --no-install-recommends libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

COPY .cache/utxo_compiler-v1.0.0/bin/utxo_compiler /opt/utxo-compiler/bin/utxo_compiler
COPY .cache/utxo_compiler-v1.0.0/share /opt/utxo-compiler/share

WORKDIR /output
ENTRYPOINT ["/opt/utxo-compiler/bin/utxo_compiler"]
