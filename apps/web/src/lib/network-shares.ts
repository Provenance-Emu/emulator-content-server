import type { NetworkShareDraft } from '@ecs/client';

export interface ShareForm {
  address: string;
  username: string;
  password: string;
}

/** What is wrong with the form in words the owner can act on, or null when it can be sent. */
export function shareFormProblem(form: ShareForm): string | null {
  const address = form.address.trim();
  if (!address) return 'Enter the share address.';
  const rest = /^smb:\/\//i.test(address)
    ? address.slice(6)
    : address.startsWith('//') || address.startsWith('\\\\')
      ? address.slice(2)
      : null;
  if (rest === null) return 'Start the address with smb://, for example smb://nas.local/games.';
  const [computer = '', share = ''] = rest.split(/[\\/]/);
  if (computer.includes('@'))
    return 'Leave the name and password out of the address and type them below.';
  if (!computer || !share)
    return 'Add the share name after the computer, for example smb://nas.local/games.';
  if (form.password && !form.username.trim()) return 'Enter the name that goes with that password.';
  return null;
}

/** The request for a form that passed `shareFormProblem`. New shares are kept up to date. */
export function shareDraft(form: ShareForm, libraryId: string): NetworkShareDraft {
  const username = form.username.trim();
  return {
    address: form.address.trim(),
    ...(username ? { username } : {}),
    ...(username && form.password ? { password: form.password } : {}),
    libraryId,
    watch: true,
  };
}
