"""Private HTTPS CONNECT relay for BigQuery. Never terminate TLS or log request contents."""
import asyncio
import ipaddress
import socket

DESTINATIONS = {b'bigquery.googleapis.com:443', b'oauth2.googleapis.com:443'}


async def transfer(reader, writer):
    while True:
        data = await asyncio.wait_for(reader.read(65536), 120)
        if not data:
            return
        writer.write(data)
        await asyncio.wait_for(writer.drain(), 30)


async def serve(reader, writer):
    upstream = None
    tasks = []
    try:
        header = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 5)
        request = header.split(b'\r\n', 1)[0].split()
        if (len(request) != 3 or request[0] != b'CONNECT' or request[1] not in DESTINATIONS
                or request[2] not in (b'HTTP/1.0', b'HTTP/1.1')):
            writer.write(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
            await writer.drain()
            return
        host = request[1].split(b':')[0].decode('ascii')
        addresses = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(
            host, 443, family=socket.AF_INET, type=socket.SOCK_STREAM), 5)
        for entry in addresses[:3]:
            address = ipaddress.ip_address(entry[4][0])
            if not address.is_global or address.is_multicast:
                continue
            try:
                remote, upstream = await asyncio.wait_for(asyncio.open_connection(str(address), 443), 3)
                break
            except (OSError, asyncio.TimeoutError):
                continue
        if upstream is None:
            return
        writer.write(b'HTTP/1.1 200 Connection established\r\n\r\n')
        await writer.drain()
        tasks = [asyncio.create_task(transfer(reader, upstream)), asyncio.create_task(transfer(remote, writer))]
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        pass
    finally:
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        writer.close()
        if upstream:
            upstream.close()


async def main():
    server = await asyncio.start_server(serve, '0.0.0.0', 8443, limit=8192)
    async with server:
        await server.serve_forever()


if __name__ == '__main__':
    asyncio.run(main())
