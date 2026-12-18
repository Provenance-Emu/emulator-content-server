<script lang="ts">
  // The less frequent actions of one row, behind a single "More" button.
  // A native popover sits in the top layer, so a scrolling table never clips it.
  import Icon from './Icon.svelte';

  export interface MenuAction {
    label: string;
    detail?: string;
    disabled?: boolean;
    onselect: () => void;
  }

  let { label, actions }: { label: string; actions: MenuAction[] } = $props();

  const id = `menu-${Math.random().toString(36).slice(2, 10)}`;
  let trigger = $state<HTMLButtonElement>();
  let menu = $state<HTMLDivElement>();
  let open = $state(false);

  function items(): HTMLButtonElement[] {
    return [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
  }
  function place() {
    if (!trigger || !menu) return;
    const box = trigger.getBoundingClientRect();
    const width = menu.offsetWidth;
    const below = box.bottom + 4 + menu.offsetHeight <= window.innerHeight;
    menu.style.left = `${Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8))}px`;
    menu.style.top = below ? `${box.bottom + 4}px` : `${Math.max(8, box.top - 4 - menu.offsetHeight)}px`;
  }
  function show(focus: 'first' | 'last' = 'first') {
    if (!menu) return;
    menu.showPopover();
    place();
    const list = items();
    (focus === 'first' ? list[0] : list.at(-1))?.focus();
  }
  function hide(returnFocus = true) {
    if (!menu || !open) return;
    menu.hidePopover();
    if (returnFocus) trigger?.focus();
  }
  function choose(action: MenuAction) {
    hide();
    action.onselect();
  }
  function onTriggerKey(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      show(event.key === 'ArrowDown' ? 'first' : 'last');
    }
  }
  function onMenuKey(event: KeyboardEvent) {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (index: number) => list[(index + list.length) % list.length]?.focus();
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(list.length - 1);
    else if (event.key === 'Escape') hide();
    else if (event.key === 'Tab') {
      // Let Tab move focus on as usual; only close the menu.
      hide(false);
      return;
    } else return;
    event.preventDefault();
  }
  $effect(() => {
    if (!open) return;
    const close = () => hide(false);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  });
</script>

<button
  bind:this={trigger}
  type="button"
  class="icon-only small quiet action-menu-trigger"
  aria-label={label}
  title={label}
  aria-haspopup="menu"
  aria-expanded={open}
  aria-controls={id}
  onclick={() => (open ? hide() : show())}
  onkeydown={onTriggerKey}
>
  <Icon name="more" />
</button>
<div
  bind:this={menu}
  {id}
  class="action-menu"
  role="menu"
  aria-label={label}
  popover="auto"
  tabindex="-1"
  ontoggle={(event) => (open = (event as ToggleEvent).newState === 'open')}
  onkeydown={onMenuKey}
>
  {#each actions as action (action.label)}
    <button type="button" role="menuitem" disabled={action.disabled} onclick={() => choose(action)}>
      <span>{action.label}</span>
      {#if action.detail}<small>{action.detail}</small>{/if}
    </button>
  {/each}
</div>
