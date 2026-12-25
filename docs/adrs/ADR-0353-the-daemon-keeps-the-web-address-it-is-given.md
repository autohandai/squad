# ADR-0353: The daemon keeps the web address it is given

Status: accepted, 2026-12-26
Amends: ADR-0305 (the daemon starts the bridge with Squad's keys)

## Context

After the Squad of ADR-0352 was stopped and 0.1.28 opened on the right folder,
its window still did not become ready. `web-server.log` repeated
`listen EADDRINUSE: address already in use 127.0.0.1:19822`, and `server.log`
showed the daemon restarting the bridge every few seconds. 19822 is the
daemon's own port; the bridge belongs on 19821.

The app starts its daemon with `--port 19822 --open-url http://127.0.0.1:19821`.
`resolve_config` ended with: if the address is the default one, replace it by
this process's own host and port. That was meant for "only the port was
changed", but it could not tell a default nobody touched from the same text
given on purpose. `device-registration.json` showed the result:
`"openUrl": "http://127.0.0.1:19822"`.

The line is as old as the repository. It did no harm while the app started the
bridge with its own, correct settings. Since 0.1.28 the daemon starts it, to
hand over Squad's keys, and it used the wrong port. The Squad nested by
ADR-0352 did come up, but without its keys and unable to save. A likely reason,
not traced, is that its folder path is too long for the daemon's socket, so the
app fell back to starting the bridge itself.

## Decision

An address given on the command line is kept, also when it equals the default.
Without one, the address follows the port as before.

## Consequences

- The app, its daemon and `squad` on the command line agree on the web port.
- An address from `config.json` or the environment that equals the default is
  still replaced when only the port differs; telling those apart was not needed.
- On an installed 0.1.28, `"openUrl": "http://127.0.0.1:19821/"` in
  `~/.autohand/squad/config.json` avoids the fault, because the text differs
  from the default. The owner's Mac was brought back this way and reported
  `gate: enforce`, writable. It stays valid after the fix.
- The release checks did not start the packaged app with its default ports,
  which is how this shipped. A check that does is still to be written.
