// El protocolo de persistencia se prueba por separado; estos tests aíslan la interfaz.
export async function preparePendingRankedFixture({ start, accountId, mode }) {
  const ticket = await start('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  return {
    record: { ...ticket, accountId, mode, replay: '' },
    release() {},
  };
}
