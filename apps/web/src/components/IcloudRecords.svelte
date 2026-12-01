<script lang="ts">
  import type { ContentClient, IcloudRecordPage } from '@ecs/client';
  import { explain } from '../lib/problems';

  let { client, snapshot }: { client: ContentClient; snapshot: string } = $props();
  let page = $state<IcloudRecordPage | null>(null);
  let offset = $state(0);
  let busy = $state(false);
  let error = $state('');
  let draft = $state('');
  let query = $state('');
  let recordType = $state<'' | 'ROM' | 'SaveState'>('');
  let request = 0;
  function apply() {
    query = draft.trim();
    page = null;
    void load(0);
  }
  async function load(start: number) {
    const id = ++request;
    offset = start;
    page = null;
    busy = true;
    error = '';
    try {
      const result = await client.icloudRecords(snapshot, start, {q: query, ...(recordType ? {recordType} : {})});
      if (id === request) page = result;
    } catch (cause) {
      if (id === request) { page = null; error = explain(cause); }
    } finally {
      if (id === request) busy = false;
    }
  }
</script>

<details ontoggle={(event) => { if (event.currentTarget.open && !page) void load(0); }}>
  <summary>Browse CloudKit records</summary>
  <form onsubmit={(event) => { event.preventDefault(); apply(); }}>
    <label>Title, filename or game ID <input type="search" maxlength="512" bind:value={draft} /></label>
    <label>Record type
      <select value={recordType} onchange={(event) => { recordType = event.currentTarget.value as typeof recordType; apply(); }}>
        <option value="">All records</option><option value="ROM">ROMs</option><option value="SaveState">Save states</option>
      </select>
    </label>
    <button type="submit">Search</button>
  </form>
  {#if busy}<p role="status">Loading records…</p>{/if}
  {#if error}<p role="alert">{error}</p><button onclick={() => void load(offset)}>Retry</button>{/if}
  {#if page}
    {#if page.total}
      <p>Records {offset + 1}–{offset + page.records.length} of {page.total}</p>
      <ul>
        {#each page.records as record}
          <li><details><summary>{record.recordType} · {record.label}</summary>
            <dl><dt>Record name</dt><dd><code>{record.recordName}</code></dd>
              <dt>Game ID</dt><dd><code>{record.gameId}</code></dd></dl>
          </details></li>
        {/each}
      </ul>
      <button disabled={busy || offset === 0} onclick={() => void load(offset - 50)}>Previous</button>
      <button disabled={busy || offset + page.records.length >= page.total} onclick={() => void load(offset + 50)}>Next</button>
    {:else}<p>{query || recordType ? 'No records match these filters.' : 'No records in this preview.'}</p>{/if}
  {/if}
</details>
