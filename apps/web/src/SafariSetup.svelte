<script lang="ts">
  import type { Capabilities } from '@ecs/client';
  let { access, origin }: { access?: Capabilities['secureAccess']; origin: string } = $props();
  const addresses = $derived((access?.names ?? []).filter(name =>
    /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)[0-9.]+$/.test(name) || /^[a-z0-9-]+\.local$/i.test(name)));
</script>

<section aria-labelledby="safari-setup">
  <h2 id="safari-setup">Safari web app</h2>
  {#if access && addresses.length}
    <p>On the server computer, download the Apple profile from <code>{origin}/setup/secure-access.mobileconfig</code> and AirDrop it to your iPhone or iPad.</p>
    <p>Compare the SHA-256 fingerprint with the server before trusting the certificate.</p>
    <code class="browser-fingerprint">{access.fingerprint}</code>
    <ol class="browser-steps">
      <li>Install the profile in Settings, then enable it under General › About › Certificate Trust Settings.</li>
      <li>Open the address in Safari on the same network.
        {#each addresses as name}<div><code>https://{name}:{access.port}/ui/</code></div>{/each}
      </li>
      <li>Choose Share › Add to Home Screen. Open the app and go to Settings › This browser to check emulation features.</li>
    </ol>
  {:else}
    <p>This server has no advertised home-network HTTPS address. Update the server and start it with <code>--https-host</code> followed by this computer’s private IPv4 address to keep HTTP local. Check who can browse under network access first.</p>
  {/if}
</section>
