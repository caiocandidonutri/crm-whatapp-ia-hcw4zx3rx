routerAdd('GET', '/backend/v1/ops/ping', (e) => {
  return e.json(200, { ok: true, ts: new Date().toISOString() })
})
