<script lang="ts">
  import { ContentClient } from '@ecs/client';
  import { onDestroy } from 'svelte';
  import type { StoredSession } from './lib/session';
  import { explain } from './lib/problems';

  let {
    client,
    origin,
    onsignin,
    setup = false,
    setupCode,
    revealSetupCode,
    simple = false,
    onbusy = () => {},
  }: {
    client: ContentClient;
    origin: string;
    onsignin: (session: StoredSession) => void;
    /** True when the server has no owner yet and is asking for its bootstrap token. */
    setup?: boolean;
    setupCode?: string;
    revealSetupCode?: () => Promise<void>;
    simple?: boolean;
    onbusy?: (busy: boolean) => void;
  } = $props();

  let token = $state('');
  let useToken = $state(false);
  let rememberMe = $state(false);
  let username = $state('');
  let password = $state('');
  let working = $state(false);
  let failure = $state<string | null>(null);
  let disposed = false;
  $effect(() => { onbusy(working); });
  $effect(() => { if (setup && setupCode) token = setupCode; });
  onDestroy(() => { disposed = true; password = ''; token = ''; onbusy(false); });

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    working = true;
    failure = null;
    try {
      const pasted = token.trim();
      const authentication = new ContentClient(origin);
      const session = !setup && useToken ? await tokenSession(pasted) : setup
        ? await authentication.bootstrap(pasted, username, password)
        : await authentication.login(username, password, rememberMe && origin.startsWith('https://'));
      if (disposed) return;
      password = '';
      token = '';
      onsignin(session);
    } catch (error) {
      failure = explain(error);
    } finally {
      working = false;
    }
  }

  async function tokenSession(value: string): Promise<StoredSession> {
    // Validate without mutating the application client or a different login lifetime.
    await new ContentClient(origin, value).libraries();
    return { token: value, expiresAt: new Date(Date.now() + 86400 * 1000).toISOString() };
  }
</script>

<section class="sign-in-panel">
  <h2>{setup ? 'Set up your library' : 'Sign in'}</h2>
  {#if setup}
    {#if setupCode}
      <p class="dim">The setup code is filled in. Create an owner account to add games and manage this library.</p>
    {:else if revealSetupCode}
      <p class="dim">Find the setup code in Finder, open the selected file, and paste its contents here to create the owner account.</p>
      <button type="button" class="text-button" onclick={async () => {
        failure = null;
        try { await revealSetupCode?.(); }
        catch (error) { if (!disposed) failure = error instanceof Error ? error.message : String(error); }
      }}>Find setup code in Finder</button>
    {:else}
      <p class="dim">
        Create an account to add games and manage this library. Use the setup code shown when
        Emulation Server first started. It is also saved in the server’s data folder as bootstrap.token.
      </p>
    {/if}
  {:else}
    <p class="sign-in-intro">Sign in to browse your games, download them to an emulator, or play supported games in your browser.</p>
  {/if}
  <form class="stack sign-in-form" onsubmit={submit} aria-busy={working}>
    {#if setup && !(simple && setupCode)}
      <label>
        {simple ? 'Setup code' : 'Setup code (bootstrap token)'}
        <input type="password" bind:value={token} autocomplete="off" required disabled={working} />
      </label>
    {/if}
    {#if !setup && useToken}
      <label>Access token<input type="password" bind:value={token} autocomplete="off" required disabled={working} /></label>
      <p class="dim">Paste a guest or device token. This browser remembers it for up to one day; the server still enforces its expiration and permissions.</p>
    {:else}<label>
      Username
      <input bind:value={username} autocomplete="username" required disabled={working} autocapitalize="none" spellcheck="false" />
    </label>
    <label>
      Password
      <input
        type="password"
        bind:value={password}
        autocomplete={setup ? 'new-password' : 'current-password'}
        required
        disabled={working}
      />
    </label>{/if}
    {#if !setup && !useToken && origin.startsWith('https://')}
      <label class="remember-sign-in">
        <input type="checkbox" bind:checked={rememberMe} disabled={working} />
        Stay signed in for up to 30 days on this device
      </label>
      <p class="dim">Use only on a trusted device. Return to this same HTTPS address after updates.</p>
    {/if}
    <button type="submit" class="primary" disabled={working}>
      {working ? (setup ? 'Creating your account…' : 'Signing in…') : setup ? simple ? 'Create account' : 'Create owner' : useToken ? 'Connect with token' : 'Sign in'}
    </button>
  </form>
  {#if !setup}
    <p class="sign-in-help dim">Use the account provided by the person who manages this library. If this is your library, use the account you created during setup.</p>
    <details open={!simple || useToken}><summary>More sign-in options</summary><button class="text-button" type="button" disabled={working} onclick={() => { useToken = !useToken; token = ''; password = ''; failure = null; }}>{useToken ? 'Use username and password' : 'Use an access token'}</button></details>
    <p class="dim">This browser stays signed in until the session expires or you sign out.</p>
  {/if}
  {#if failure}
    <p class="problem" role="alert">{failure}</p>
  {/if}
</section>

<style>
  .remember-sign-in {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .remember-sign-in input[type="checkbox"] {
    width: auto;
    flex: none;
  }
</style>
