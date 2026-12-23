// v2.32 undo regression (locked slide): strokeId must be captured
// synchronously before emit; undone stroke never stored/broadcast.
import { readFileSync } from 'node:fs';
const client = readFileSync(new URL('../src/lib/useRoomSocket.ts', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
function assert(c, m) { if (!c) { console.error('FAIL', m); process.exit(1); } }
assert(client.includes('const removedId = list[list.length - 1].id;'), 'synchronous removedId from ref');
assert(client.indexOf('const removedId') < client.indexOf("emit('undo-stroke'"), 'id captured before emit');
assert(!client.includes('let removedId'), 'no async-updater removedId capture');
assert(client.includes('if (!list.length) return;'), 'empty undo does not consume/emit');
assert(client.includes('undoneIdsRef.current.has(stroke.id)'), 'client ignores undone stroke-end');
assert(server.includes('if (room.undoneStrokeIds?.[stroke.id]) return;'), 'server neither stores nor broadcasts undone stroke');
assert(server.includes('delete room.undoneStrokeIds[restored.id]'), 'redo clears tombstone');
console.log('PASS undo locked slide: sync strokeId, tombstone guard client+server, redo clears');
