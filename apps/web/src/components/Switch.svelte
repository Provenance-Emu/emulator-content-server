<script lang="ts">
  // An on/off setting that takes effect as soon as it changes. A checkbox with role="switch",
  // so keyboard, screen reader and form behaviour all come from the browser.
  let {
    checked,
    label,
    detail,
    disabled = false,
    onchange,
  }: {
    checked: boolean;
    label: string;
    detail?: string;
    disabled?: boolean;
    onchange: (checked: boolean) => void;
  } = $props();
</script>

<label class="switch-row">
  <span class="switch-text">
    <span>{label}</span>
    {#if detail}<small class="dim">{detail}</small>{/if}
  </span>
  <input
    type="checkbox"
    role="switch"
    class="switch"
    {checked}
    {disabled}
    onchange={(event) => onchange(event.currentTarget.checked)}
  />
</label>
