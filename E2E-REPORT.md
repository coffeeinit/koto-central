# Central plus agent end to end report

Date: 2026-12-19.
Central ran on a local port in multi mode.
State used a temp SQLite database.
Login used admin and admin.
Koto binary built from the CLI agent tree.
Agent used a temp KOTO_HOME.
No token value prints in this report.

## Results

| Step | Result |
|---|---|
| Build koto binary | Pass |
| Start Central | Pass |
| Login admin and admin | Pass |
| Create join token by API | Pass |
| Run koto agent join | Pass |
| Agent config mode 0600 | Pass |
| Node appears in Central | Pass |
| Node status Connected | Pass |
| Node transport agent | Pass |
| Heartbeat capacity arrives | Pass |
| Heartbeat metrics arrive | Pass |
| Node logs endpoint answers | Pass |
| VM sync arrives, empty list | Pass |
| Queue node.logs command | Pass |
| Node.logs ack success | Pass |
| Vm.stats on missing VM fails clean | Pass |
| Watch revision bumps | Pass |
| Agent status hides token | Pass |
| SIGTERM stops agent clean | Pass |

## Bug found and fixed

Central rejected the node.logs action.
The command route had no node.logs branch.
The endpoint map had no node.logs entry.
The endpoint map had no vm.stats entry.
Central now routes node.logs to the agent queue.
The endpoint map now holds vm.stats, vm.wait, and vm.inspect.
The endpoint map now holds image.save and image.load.
The endpoint map now holds compose.up and compose.down.
The endpoint map now holds node.logs.
The full test ran again after the fix.
All steps pass after the fix.

## Notes

Node log lines were empty in the temp home.
No VM ran in this test.
Live VM work needs a KVM host.
