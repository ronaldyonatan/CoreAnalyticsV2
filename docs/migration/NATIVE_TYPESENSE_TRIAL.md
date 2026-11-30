# Native Connections: Typesense local trial

The native Connections trial can authorize a specific private IPv4 address and port for Typesense with `--allow-typesense-host IP:PORT`. This is scoped to native Connections requests in the local trial. It does not change the legacy connector policy or authorize other endpoints.

HTTPS remains the default. If a local Typesense server actually uses HTTP, additionally pass `--allow-typesense-http IP:PORT` with the same endpoint. That permits an unencrypted connection for that endpoint only; credentials and data travel without TLS on that connection. Do not select HTTP for a server offering HTTPS.

For example, append these flags to the existing local trial command when the server is at `172.16.20.49:8108` and uses HTTP:

```text
--connections-trial --allow-typesense-host 172.16.20.49:8108 --allow-typesense-http 172.16.20.49:8108
```

The trial supports testing Connections, browsing Direct dataset collections, and native chart aggregation through the existing Typesense connector. Chart aggregation rejects collections larger than 10,000 documents or 4 MiB instead of returning a partial result. Typesense pipeline execution, imported credentials, and the complete BEAM migration remain unfinished. Use an actual server and authorized account to validate the connection separately.
