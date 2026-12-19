<script lang="ts">
  import { onMount } from 'svelte';
  import EmulationSettings from './EmulationSettings.svelte';
  import Icon from './components/Icon.svelte';
  import InlineNotice from './components/InlineNotice.svelte';
  import { browserFeatures } from './lib/browser-features';
  import { installPrompt } from './lib/install-prompt';
  import { abilityHelp, browserKind, installAdvice, needsSecureAddress, runsInstalled, secureSetup, type BrowserScope } from './lib/this-browser';
  import type { Capabilities } from '@ecs/client';

  let { secureAccess }: { secureAccess?: Capabilities['secureAccess'] } = $props();

  const scope = globalThis as unknown as BrowserScope;
  const browser = browserKind(scope);
  const secure = scope.isSecureContext === true;
  const features = browserFeatures();
  const offer = installPrompt();
  const available = offer.available;
  let installed = $state(runsInstalled(scope));
  let outcome = $state('');
  const windows = /Windows NT/.test(scope.navigator?.userAgent ?? '');
  const advice = $derived(installAdvice({ browser, installed, promptAvailable: $available, secure, windows }));
  const missing = features.list()
    .filter(feature => !feature.available && feature.group !== 'Layout')
    .map(feature => ({ ...feature, help: abilityHelp(feature.id, { browser, secure }) }));
  const fixable = missing.filter(feature => feature.help?.kind === 'switch' && !['wasm.simd', 'wasm.relaxedSimd', 'wasm.memory64'].includes(feature.id));
  const groups = ['Emulation', 'Graphics', 'Storage', 'Controllers', 'Sound', 'Screen', 'Layout'] as const;

  const setup = $derived(secureSetup({ browser, secure, access: secureAccess, location: scope.location }));
  const offline = secure && !!(globalThis.navigator as Navigator | undefined)?.serviceWorker?.controller;
  async function install() {
    outcome = '';
    if (await offer.accept()) installed = true;
    else outcome = 'Not installed. You can install it later from the browser menu.';
  }

  // undefined: this browser cannot be asked. null: not asked yet.
  const storage = (globalThis.navigator as Navigator | undefined)?.storage;
  const canKeep = typeof storage?.persist === 'function' && typeof storage.persisted === 'function';
  let kept = $state<boolean | null>(null);
  let keepRefused = $state(false);
  onMount(() => {
    if (canKeep) void storage!.persisted().then(value => { kept = value; }, () => {});
  });
  async function keep() {
    keepRefused = false;
    try {
      kept = await storage!.persist();
      keepRefused = !kept;
    } catch {
      keepRefused = true;
    }
  }
</script>

<h1>This browser</h1>
<p class="dim">Settings for the browser you are using now. They do not change the server or anyone else’s device.</p>

{#if setup}<section aria-labelledby="browser-secure-heading">
  <h2 id="browser-secure-heading">Secure address</h2>
  <p class="dim">This server also answers at a secure https address on your network. Trust its certificate once on this device, then open the secure address. You sign in again there.</p>
  <p>Before trusting the profile, compare its fingerprint with the one on the server computer.</p>
  <ol class="browser-steps">
    <li><a href={setup.profile} download>{setup.profileLabel}</a></li>
    {#each setup.steps as step}<li>{step}</li>{/each}
    <li><a href={setup.address}>Open {setup.address}</a></li>
  </ol>
  {#if setup.alternatives.length}<p class="dim">If that address does not open on this device, try {#each setup.alternatives as alternative, index (alternative)}{index ? ' or ' : ''}<a href={alternative}>{alternative}</a>{/each}.</p>{/if}
  <p class="dim">Certificate fingerprint (SHA-256): <code class="browser-fingerprint">{setup.fingerprint}</code></p>
</section>{/if}

<section aria-labelledby="browser-install-heading">
  <h2 id="browser-install-heading">Install as an app</h2>
  {#if advice.kind === 'installed'}
    <p class="browser-state on"><Icon name="check" />Installed. This window opened from your home screen, dock, or app list.</p>
  {:else if advice.kind === 'prompt'}
    <p class="dim">Put your library on the home screen, dock, or app list. It opens in its own window without browser toolbars.</p>
    <div class="ui-actions"><button type="button" class="primary" onclick={() => void install()}>Install</button></div>
  {:else if advice.kind === 'steps'}
    <p class="dim">Put your library on the home screen, dock, or app list. It opens in its own window without browser toolbars.</p>
    <ol class="browser-steps">{#each advice.steps as step}<li>{step}</li>{/each}</ol>
    {#if advice.note}<InlineNotice>{advice.note}</InlineNotice>{/if}
  {:else}
    <InlineNotice>{advice.reason}</InlineNotice>
  {/if}
  {#if outcome}<InlineNotice kind="status">{outcome}</InlineNotice>{/if}
  <p class="dim">{offline
    ? 'This browser keeps a copy of the interface, so it still opens and tells you when the server cannot be reached. Games, covers and saves always come from the server.'
    : secure
      ? 'After the next visit this browser keeps a copy of the interface, so it still opens when the server cannot be reached.'
      : 'Opening without a connection needs a secure address: https, or http://localhost on the server’s own computer.'}</p>
</section>

{#if canKeep}<section aria-labelledby="browser-keep-heading">
  <h2 id="browser-keep-heading">Saved data in this browser</h2>
  <p class="dim">Game saves waiting to upload and downloaded emulator files are stored in this browser. A browser may clear them when the device runs low on space unless it is asked to keep them.</p>
  {#if kept}
    <p class="browser-state on"><Icon name="check" />This browser keeps the data until you clear it yourself.</p>
  {:else}
    <div class="ui-actions"><button type="button" disabled={kept === null} onclick={() => void keep()}>Ask the browser to keep it</button></div>
    {#if keepRefused}<InlineNotice kind="status">The browser did not agree. Installing the app or adding a bookmark usually makes it say yes; then ask again.</InlineNotice>{/if}
  {/if}
</section>{/if}

<EmulationSettings />

<section aria-labelledby="browser-more-heading">
  <h2 id="browser-more-heading">Turn on more</h2>
  {#if !secure}<InlineNotice>This address starts with http. Browsers hold back several abilities until the server is opened at an https address, or on the computer it runs on at http://localhost.</InlineNotice>{/if}
  {#if fixable.length}
    <p class="dim">These are missing here and can be switched on. A page cannot change them for you, so each one says where to look.</p>
    <ul class="browser-abilities">{#each fixable as feature (feature.id)}
      <li><strong>{feature.label}</strong>{#if feature.use}{' '}<span class="dim">· {feature.use}</span>{/if}<p>{feature.help?.text}</p></li>
    {/each}</ul>
  {:else}
    <p class="dim">No other browser switches to check.</p>
  {/if}
  <details class="browser-everything" open>
    <summary>Everything this browser offers</summary>
    {#each groups as group (group)}
      <h3>{group}</h3>
      <ul class="status-features">{#each features.list().filter(feature => feature.group === group) as feature (feature.id)}
        <li class:on={feature.available}><Icon name={feature.available ? 'check' : 'close'} /><span>{feature.label}</span>{#if !feature.available && !secure && needsSecureAddress(feature.id, browser)}<span class="dim"> · needs https</span>{/if}<span class="visually-hidden">{feature.available ? 'available' : 'not available'}</span></li>
      {/each}</ul>
    {/each}
    {#if missing.some(feature => feature.help?.kind === 'elsewhere')}<p class="dim">Some controller abilities exist only in Chrome and Edge on a computer.</p>{/if}
  </details>
</section>
