<script lang="ts">
  import type { ContentClient, IcloudRecordPage } from '@ecs/client';
  import { explain } from '../lib/problems';

  let { client, snapshot }: { client: ContentClient; snapshot: string } = $props();
  let page = $state<IcloudRecordPage | null>(null);
  let offset = $state(0);
  let busy = $state(false);
  let error = $state('');
  async function load(start: number) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      page = await client.icloudRecords(snapshot, start);
      offset = start;
    } catch (cause) {
      error = explain(cause);
    } finally {
      busy = false;
    }
  }
</script>

<details ontoggle={(event) => { if (event.currentTarget.open && !page) void load(0); }}>
  <summary>Browse CloudKit records</summary>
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
    {:else}<p>No records in this preview.</p>{/if}
  {/if}
</details>
