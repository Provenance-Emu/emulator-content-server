<script lang="ts">
  import type { ContentClient, NetworkShare } from '@ecs/client';
  import { onDestroy, onMount } from 'svelte';
  import FormField from './components/FormField.svelte';
  import InlineNotice from './components/InlineNotice.svelte';
  import { shareDraft, shareFormProblem } from './lib/network-shares';
  import { explain } from './lib/problems';
  let {
    client,
    libraryId,
    onadded,
    onbusy = () => {},
  }: {
    client: ContentClient;
    libraryId: string;
    onadded: () => void | Promise<void>;
    onbusy?: (busy: boolean) => void;
  } = $props();
  let available = $state(false);
  let shares = $state<NetworkShare[]>([]);
  let address = $state(''),
    username = $state(''),
    password = $state('');
  let busy = $state(false);
  let failure = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let disposed = false;
  $effect(() => {
    onbusy(busy);
  });
  onMount(async () => {
    try {
      // Only a server that can connect a share itself offers this. Others say nothing.
      if ((await client.capabilities()).features.networkShares !== true || disposed) return;
      available = true;
      shares = (await client.networkShares()).items;
    } catch {
      /* A server that cannot be asked offers no share form. */
    }
  });
  onDestroy(() => {
    disposed = true;
    onbusy(false);
  });
  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    failure = notice = null;
    try {
      await action();
    } catch (error) {
      if (!disposed) failure = explain(error);
    } finally {
      if (!disposed) busy = false;
    }
  }
  function add(event: SubmitEvent) {
    event.preventDefault();
    const form = { address, username, password };
    const problem = shareFormProblem(form);
    if (problem) {
      failure = problem;
      return;
    }
    void run(async () => {
      const share = await client.addNetworkShare(shareDraft(form, libraryId));
      if (disposed) return;
      shares = [...shares, share];
      address = username = password = '';
      notice = 'Share connected. It will reconnect by itself whenever the server starts.';
      await onadded();
    });
  }
  const reconnect = (share: NetworkShare) =>
    run(async () => {
      const next = await client.connectNetworkShare(share.id);
      if (disposed) return;
      shares = shares.map((item) => (item.id === next.id ? next : item));
      if (next.state === 'connected') await onadded();
    });
  const forget = (share: NetworkShare) =>
    run(async () => {
      await client.forgetNetworkShare(share.id);
      if (disposed) return;
      shares = shares.filter((item) => item.id !== share.id);
      notice = 'Sign-in forgotten. The folder stays in your library.';
    });
</script>

{#if available}<details class="setup-alternative" open={shares.some((share) => share.state === 'offline')}>
    <summary>My games are on a NAS or another computer</summary>
    <p>
      Enter the shared folder. The server connects it now and again each time it starts, so
      nothing needs to be opened by hand after a restart.
    </p>
    <form class="settings-form" onsubmit={add}>
      <FormField label="Share address" help="For example smb://nas.local/games">
        {#snippet children(field)}<input
            {...field}
            bind:value={address}
            disabled={busy}
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder="smb://"
          />{/snippet}
      </FormField>
      <FormField label="Name" help="Leave empty if the share needs no sign-in.">
        {#snippet children(field)}<input
            {...field}
            bind:value={username}
            disabled={busy}
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
          />{/snippet}
      </FormField>
      <FormField label="Password">
        {#snippet children(field)}<input
            {...field}
            type="password"
            bind:value={password}
            disabled={busy}
            autocomplete="off"
          />{/snippet}
      </FormField>
      <div class="ui-actions">
        <button type="submit" disabled={busy}>{busy ? 'Connecting…' : 'Connect and add'}</button>
      </div>
    </form>
    <p class="dim">
      The sign-in is kept on the server computer, in a file only its owner account can read.
    </p>
    {#if failure}<InlineNotice kind="error">{failure}</InlineNotice>{/if}
    {#if notice}<InlineNotice kind="status">{notice}</InlineNotice>{/if}
    {#if shares.length}<ul class="share-list">
        {#each shares as share (share.id)}<li>
            <strong>{share.address}</strong>
            <span>· {share.state === 'connected' ? 'Connected' : 'Not connected'}</span>
            {#if share.state === 'offline' && share.problem}<p class="problem">{share.problem}</p>{/if}
            <div class="ui-actions">
              {#if share.state === 'offline'}<button
                  type="button"
                  class="small"
                  disabled={busy}
                  onclick={() => void reconnect(share)}>Try again</button
                >{/if}
              <button type="button" class="small" disabled={busy} onclick={() => void forget(share)}
                >Forget sign-in</button
              >
            </div>
          </li>{/each}
      </ul>{/if}
  </details>{/if}

<style>
  .share-list {
    padding-left: 1.25rem;
  }
  li {
    margin-block: var(--space-2);
  }
</style>
