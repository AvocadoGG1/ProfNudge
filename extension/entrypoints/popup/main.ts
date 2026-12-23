import { send, type Reply } from '../../lib/messaging';
import { createPastePanel } from '../../lib/paste-ui';
import { addRatingUrl, professorUrl } from '../../lib/rmp';
import { isValidTermEndDate, TERM_END_MAX, TERM_END_MIN, TERM_END_RANGE_ERROR } from '../../lib/terms';
import { courseKey, type AppState, type Msg, type SyncNotice, type Term, type TrackedProfessor } from '../../lib/types';
import { h } from '../../lib/ui';

export const UNDO_DELAY_MS = 5000;

// Optional "Support ProfNudge" link (Buy Me a Coffee, Ko-fi, GitHub Sponsors...). Hidden when unset.
const supportUrl: string | undefined = import.meta.env.VITE_SUPPORT_URL;

interface TermView {
  section: HTMLElement;
  label: HTMLElement;
  end: HTMLInputElement;
  hint: HTMLElement;
  profsWrap: HTMLElement;
  savedEndDate: string;
  committedEndDate: string;
  staleEndDate: boolean;
  commit: (options?: { revertInvalid?: boolean }) => void;
}

interface PendingUntrack {
  prof: TrackedProfessor;
  timer: ReturnType<typeof setTimeout>;
}

function buildTimeIso() {
  return typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : new Date().toISOString();
}

/** "v0.1.0 · dev · built Nov 21, 11:48 AM": tells you which build is loaded. */
function versionLabel() {
  const built = new Date(buildTimeIso()).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `v${browser.runtime.getManifest().version} · ${import.meta.env.DEV ? 'dev' : 'release'} · built ${built}`;
}

export function mountPopup(app: HTMLElement) {
  const top = h('div');
  const bottom = h('div');
  const termsList = h('div');
  const emptyEl = h('div', { class: 'empty', hidden: true }, 'No professors tracked yet.');
  const footerSlot = h('div');
  const undoSlot = h('div');
  const support = supportUrl
    ? h(
        'div',
        { class: 'support' },
        'ProfNudge is free. ',
        h('a', { href: supportUrl, target: '_blank', rel: 'noopener' }, 'Support ProfNudge ♥'),
      )
    : null;
  bottom.append(termsList, emptyEl, footerSlot, ...(support ? [support] : []), undoSlot);

  const paste = createPastePanel((msg) => act(msg, false));
  app.replaceChildren(top, paste.element, bottom);

  let lastState: AppState | null = null;
  let error = '';
  let notice: SyncNotice | null = null;
  let resendStatus = '';
  let lastPendingEmail: string | null = null;
  let authBusy = false;
  let unsubBusy = false;
  let footerBusy = false;
  let actionGen = 0;
  // What each part last showed, so a re-render leaves unchanged parts (and what's typed in them) alone.
  let shownTop = '';
  let shownBottom = '';
  let shownEmail: boolean | null = null;
  let pendingUntrack: PendingUntrack | null = null;
  const flushingUntracks = new Set<string>();
  const termViews = new Map<string, TermView>();
  let pendingReorder = false;
  let pendingBottomRender = false;

  async function act(msg: Msg, showError = true) {
    actionGen += 1;
    let r: Reply;
    try {
      r = await send(msg);
    } catch (e) {
      console.warn('[ProfNudge]', e);
      r = { ok: false, error: 'Couldn’t talk to ProfNudge. Try reopening the popup.' };
    }
    if (r.ok) {
      error = '';
      notice = r.notice ?? r.state.syncNotice ?? null;
    } else if (showError) {
      error = r.error;
    }
    if (r.state) render(r.state);
    else if (showError && lastState) render(lastState);
    return r;
  }

  function isHiddenProf(p: TrackedProfessor) {
    const key = courseKey(p.rmpId, p.termKey);
    if (flushingUntracks.has(key)) return true;
    return pendingUntrack !== null && courseKey(pendingUntrack.prof.rmpId, pendingUntrack.prof.termKey) === key;
  }

  function focusedTermView(): TermView | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLInputElement)) return null;
    const key = active.dataset.termKey;
    if (!key) return null;
    const view = termViews.get(key);
    return view && view.end === active ? view : null;
  }

  function flushPendingUntrack(): Promise<Reply | void> {
    if (!pendingUntrack) return Promise.resolve();
    const { prof, timer } = pendingUntrack;
    clearTimeout(timer);
    pendingUntrack = null;
    const key = courseKey(prof.rmpId, prof.termKey);
    flushingUntracks.add(key);
    if (lastState) render(lastState);
    return act({ type: 'untrack', rmpId: prof.rmpId, termKey: prof.termKey }).finally(() => {
      flushingUntracks.delete(key);
      if (lastState) render(lastState);
    });
  }

  function cancelPendingUntrack() {
    if (!pendingUntrack) return;
    clearTimeout(pendingUntrack.timer);
    pendingUntrack = null;
    if (lastState) render(lastState);
  }

  function requestUntrack(prof: TrackedProfessor) {
    const activeBefore = document.activeElement;
    const profKey = courseKey(prof.rmpId, prof.termKey);
    const rowBefore = activeBefore instanceof Element ? activeBefore.closest<HTMLElement>('.prof') : null;
    const focusInRemovedRow = rowBefore?.dataset.profKey === profKey;
    const focusOnBody = !activeBefore || activeBefore === document.body;

    void flushPendingUntrack().catch(() => {});
    pendingUntrack = {
      prof,
      timer: setTimeout(() => {
        void flushPendingUntrack().catch(() => {});
      }, UNDO_DELAY_MS),
    };
    if (lastState) render(lastState);
    if (focusInRemovedRow || focusOnBody || !document.activeElement || document.activeElement === document.body) {
      undoSlot.querySelector<HTMLButtonElement>('button')?.focus();
    }
  }

  function createTermView(t: Term): TermView {
    const label = h('strong', {}, t.label);
    const end = h('input', {
      type: 'date',
      value: t.endDate,
      min: TERM_END_MIN,
      max: TERM_END_MAX,
      title: 'Term end date',
      'data-term-key': t.key,
    });
    const hint = h('div', { class: 'err term-err', role: 'alert', hidden: true });
    const profsWrap = h('div');
    const section = h(
      'section',
      {},
      h('div', { class: 'term-head' }, label, h('span', { class: 'muted' }, 'ends ', end)),
      hint,
      profsWrap,
    );

    const view: TermView = {
      section,
      label,
      end,
      hint,
      profsWrap,
      savedEndDate: t.endDate,
      committedEndDate: t.endDate,
      staleEndDate: false,
      commit,
    };

    function showHint(message = '') {
      hint.textContent = message;
      hint.hidden = !message;
    }

    function commit({ revertInvalid = true } = {}) {
      const value = end.value;
      if (value === view.committedEndDate) {
        showHint();
        return;
      }
      if (!isValidTermEndDate(value)) {
        if (revertInvalid) end.value = view.committedEndDate;
        showHint(value ? TERM_END_RANGE_ERROR : '');
        return;
      }
      showHint();
      view.staleEndDate = false;
      view.committedEndDate = value;
      void act({ type: 'setTermEnd', termKey: t.key, endDate: value }).then((r) => {
        // A rejected date comes back as ok with the server's date, so compare instead of trusting r.ok.
        const current = r.state?.terms.find((x) => x.key === t.key)?.endDate ?? (r.ok ? value : view.savedEndDate);
        if (current === value || view.committedEndDate !== value) return;
        view.committedEndDate = current;
        // Leaving a rejected value here would resubmit it on blur or pagehide.
        // Preserve any newer draft typed while the save was in flight.
        if (end.value === value) end.value = current;
      });
    }

    end.addEventListener('input', () => {
      showHint();
    });

    end.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') {
        end.value = view.committedEndDate;
        showHint();
      }
    });

    end.addEventListener('blur', () => {
      commit();
      // A valid new commit clears staleEndDate. Unchanged and invalid edits
      // should both fall back to the latest synced date.
      if (view.staleEndDate) {
        view.staleEndDate = false;
        view.committedEndDate = view.savedEndDate;
        end.value = view.savedEndDate;
      }
      if (pendingReorder && lastState) {
        pendingReorder = false;
        shownBottom = '';
        render(lastState);
      }
    });

    return view;
  }

  /** `background`: nobody asked for this render, so it must not take focus away. */
  function render(st: AppState, background = false) {
    lastState = st;
    if (!st.pendingEmail || st.email || st.pendingEmail !== lastPendingEmail) resendStatus = '';
    lastPendingEmail = st.pendingEmail;
    const focused = document.activeElement;
    const topKey = JSON.stringify([st.email, st.pendingEmail, Boolean(st.unsubscribed), error, notice, resendStatus]);
    if (topKey !== shownTop) {
      shownTop = topKey;
      renderTop(st);
    }
    const pendingKey = pendingUntrack ? courseKey(pendingUntrack.prof.rmpId, pendingUntrack.prof.termKey) : null;
    const bottomKey = JSON.stringify([st.email, st.terms, st.professors, pendingKey, [...flushingUntracks].sort()]);
    if (bottomKey !== shownBottom) {
      if (background && bottom.contains(focused) && !focusedTermView()) {
        pendingBottomRender = true;
      } else {
        pendingBottomRender = false;
        shownBottom = bottomKey;
        renderBottom(st);
      }
    }
    // Updating the paste panel rebuilds its buttons and checkboxes, but not its text fields.
    if (!(background && paste.element.contains(focused) && !focused?.matches('textarea, input[type=search]'))) paste.update(st);
  }

  function unsubscribedBanner() {
    const btn = h(
      'button',
      {
        class: 'link',
        type: 'button',
        disabled: unsubBusy,
        onclick: async () => {
          if (unsubBusy) return;
          unsubBusy = true;
          btn.disabled = true;
          try {
            await act({ type: 'setUnsubscribed', unsubscribed: false });
          } finally {
            unsubBusy = false;
            btn.disabled = false;
            const liveBtn = top.querySelector<HTMLButtonElement>('.unsubscribed-banner button');
            if (liveBtn) liveBtn.disabled = false;
          }
        },
      },
      'Turn reminders back on',
    );
    return h(
      'div',
      { class: 'notice banner unsubscribed-banner', role: 'status' },
      h('span', {}, 'Reminder emails are paused (unsubscribed).'),
      btn,
    );
  }

  function renderTop(st: AppState) {
    const header = h(
      'header',
      {},
      h('div', {}, h('h1', {}, '🔔 ProfNudge'), h('div', { class: 'muted version', title: `Built ${new Date(buildTimeIso()).toLocaleString()}` }, versionLabel())),
      h('span', { class: 'muted' }, st.email ?? 'Not signed in'),
    );

    const account = st.email ? null : signInSection(st);
    const unsub = st.email && st.unsubscribed ? unsubscribedBanner() : null;
    const feedback = error ? h('div', { class: 'err', role: 'alert' }, error) : notice ? noticeBanner(notice) : null;
    top.replaceChildren(
      header,
      ...(account ? [account] : []),
      ...(unsub ? [unsub] : []),
      ...(feedback ? [feedback] : []),
    );
  }

  function noticeBanner({ kind, message }: SyncNotice) {
    if (kind === 'offline') return h('div', { class: 'notice', role: 'status' }, message);
    const dismiss = () => {
      notice = null;
      void act({ type: 'clearNotice' });
    };
    return h(
      'div',
      { class: 'err banner', role: 'alert' },
      h('span', {}, message),
      h('button', { class: 'icon', type: 'button', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: dismiss }, '✕'),
    );
  }

  function renderUndoBanner() {
    if (!pendingUntrack) {
      undoSlot.replaceChildren();
      return;
    }
    undoSlot.replaceChildren(
      h(
        'div',
        { class: 'undo-banner', role: 'status', 'aria-live': 'polite' },
        h('span', { class: 'undo-text' }, `Untracked ${pendingUntrack.prof.name}`),
        h('span', { class: 'muted', 'aria-hidden': 'true' }, ' · '),
        h('button', { class: 'link', type: 'button', onclick: cancelPendingUntrack }, 'Undo'),
      ),
    );
  }

  function renderBottom(st: AppState) {
    const terms = [...st.terms].sort((a, b) => b.endDate.localeCompare(a.endDate));
    const focusedView = focusedTermView();
    const visibleViews: TermView[] = [];
    const visibleKeys = new Set<string>();

    for (const t of terms) {
      const profs = st.professors.filter((p) => p.termKey === t.key && !isHiddenProf(p));
      if (!profs.length) continue;
      visibleKeys.add(t.key);
      let view = termViews.get(t.key);
      if (!view) {
        view = createTermView(t);
        termViews.set(t.key, view);
      }
      const dateChanged = view.savedEndDate !== t.endDate;
      view.label.textContent = t.label;
      view.savedEndDate = t.endDate;
      if (view !== focusedView) {
        view.committedEndDate = t.endDate;
        view.end.value = t.endDate;
        view.staleEndDate = false;
      } else if (dateChanged) {
        view.staleEndDate = true;
      }
      view.profsWrap.replaceChildren(
        ...profs.map((p) =>
          h(
            'div',
            { class: 'prof', 'data-prof-key': courseKey(p.rmpId, p.termKey) },
            h(
              'div',
              { class: 'name' },
              h('div', {}, h('a', { href: professorUrl(p.rmpId), target: '_blank', style: 'color:inherit' }, p.name)),
              h('div', { class: 'muted' }, p.school),
            ),
            p.status === 'waiting'
              ? h('a', { class: 'btn primary', href: addRatingUrl(p.rmpId), target: '_blank' }, 'Review now')
              : h('span', { class: `badge ${p.status}` }, p.status === 'done' ? '✓ Reviewed' : 'Skipped'),
            h(
              'button',
              {
                class: 'icon',
                type: 'button',
                title: 'Untrack',
                'aria-label': `Stop tracking ${p.name}`,
                onclick: () => requestUntrack(p),
              },
              '✕',
            ),
          ),
        ),
      );
      visibleViews.push(view);
    }

    for (const [key, view] of termViews) {
      if (!visibleKeys.has(key)) {
        view.section.remove();
        termViews.delete(key);
      }
    }

    const desiredSections = visibleViews.map((v) => v.section);
    if (focusedView && termsList.contains(focusedView.section)) {
      for (const sec of desiredSections) {
        if (!termsList.contains(sec)) termsList.append(sec);
      }
      const inOrder =
        termsList.children.length === desiredSections.length &&
        desiredSections.every((sec, i) => termsList.children[i] === sec);
      if (!inOrder) pendingReorder = true;
    } else {
      termsList.replaceChildren(...desiredSections);
      pendingReorder = false;
    }

    emptyEl.hidden = visibleViews.length > 0;

    const signedIn = Boolean(st.email);
    if (signedIn !== shownEmail) {
      shownEmail = signedIn;
      if (signedIn) {
        const signOutBtn = h('button', { type: 'button', disabled: footerBusy }, 'Sign out');
        const deleteBtn = h('button', { type: 'button', disabled: footerBusy }, 'Delete my account');
        const setFooterBusy = (v: boolean) => {
          footerBusy = v;
          signOutBtn.disabled = v;
          deleteBtn.disabled = v;
        };
        signOutBtn.addEventListener('click', async () => {
          if (footerBusy) return;
          setFooterBusy(true);
          try {
            await flushPendingUntrack();
            await act({ type: 'signOut' });
          } finally {
            setFooterBusy(false);
          }
        });
        deleteBtn.addEventListener('click', async () => {
          if (footerBusy) return;
          if (!confirm('Delete your ProfNudge account and all tracked professors? This cannot be undone.')) return;
          setFooterBusy(true);
          try {
            if (pendingUntrack) {
              clearTimeout(pendingUntrack.timer);
              pendingUntrack = null;
            }
            await act({ type: 'deleteAccount' });
          } finally {
            setFooterBusy(false);
          }
        });
        footerSlot.replaceChildren(h('footer', {}, signOutBtn, deleteBtn));
      } else {
        footerSlot.replaceChildren();
      }
    }

    renderUndoBanner();
  }

  function signInSection(st: AppState) {
    if (st.pendingEmail) {
      const pending = st.pendingEmail;
      const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '10', placeholder: 'Code', 'aria-label': 'Verification code', required: true });
      const signInBtn = h('button', { class: 'primary', type: 'submit', disabled: authBusy }, 'Sign in');
      const resendBtn = h('button', { class: 'link', type: 'button', disabled: authBusy }, 'Send a new code');
      const cancelBtn = h('button', { class: 'link', type: 'button', disabled: authBusy }, 'Use a different email');
      const setAuthBusy = (v: boolean) => {
        authBusy = v;
        signInBtn.disabled = v;
        resendBtn.disabled = v;
        cancelBtn.disabled = v;
        if (!v) {
          for (const b of top.querySelectorAll<HTMLButtonElement>('section button')) b.disabled = false;
        }
      };
      const form = h('form', {}, code, signInBtn);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (authBusy) return;
        const trimmed = code.value.trim();
        if (!trimmed) {
          code.value = '';
          code.focus();
          return;
        }
        resendStatus = '';
        setAuthBusy(true);
        try {
          await act({ type: 'verifyCode', code: trimmed });
        } finally {
          setAuthBusy(false);
        }
      });
      resendBtn.addEventListener('click', async () => {
        if (authBusy) return;
        setAuthBusy(true);
        let r: Reply | undefined;
        try {
          r = await act({ type: 'signIn', email: pending });
        } finally {
          authBusy = false;
          resendStatus = r?.ok ? `New code sent to ${pending}.` : '';
          if (lastState) render(lastState);
          setAuthBusy(false);
        }
      });
      cancelBtn.addEventListener('click', async () => {
        if (authBusy) return;
        setAuthBusy(true);
        try {
          await act({ type: 'cancelSignIn' });
        } finally {
          setAuthBusy(false);
        }
      });
      queueMicrotask(() => {
        if (document.activeElement === document.body) code.focus();
      });
      return h(
        'section',
        {},
        h('div', { class: 'muted' }, `Enter the code we emailed to ${pending}.`),
        form,
        resendStatus ? h('div', { class: 'muted resend-status', role: 'status' }, resendStatus) : null,
        h('div', { class: 'muted' }, resendBtn, ' · ', cancelBtn),
      );
    }
    const email = h('input', { type: 'email', placeholder: 'you@school.edu', 'aria-label': 'Email address', required: true });
    const sendBtn = h('button', { class: 'primary', type: 'submit', disabled: authBusy }, 'Email me a code');
    const form = h('form', {}, email, sendBtn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (authBusy) return;
      const addr = email.value.trim();
      if (!addr) return;
      authBusy = true;
      sendBtn.disabled = true;
      try {
        await act({ type: 'signIn', email: addr });
      } finally {
        authBusy = false;
        sendBtn.disabled = false;
        for (const b of top.querySelectorAll<HTMLButtonElement>('section button')) b.disabled = false;
      }
    });
    return h('section', {}, h('div', { class: 'muted' }, 'Sign in with your email to get reminders when your term ends.'), form);
  }

  function flushOnHide() {
    const focused = focusedTermView();
    if (focused && isValidTermEndDate(focused.end.value) && focused.end.value !== focused.committedEndDate) {
      focused.commit({ revertInvalid: false });
    }
    void flushPendingUntrack().catch(() => {});
  }

  const onBottomFocusOut = (e: FocusEvent) => {
    if (!pendingBottomRender || !lastState) return;
    const next = e.relatedTarget as Node | null;
    if (next && bottom.contains(next)) return;
    pendingBottomRender = false;
    render(lastState);
  };
  const onPageHide = () => flushOnHide();
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') flushOnHide();
  };
  bottom.addEventListener('focusout', onBottomFocusOut);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibilityChange);

  /** Show local state right away, then catch up with the server. Staying offline is fine, so failures stay quiet. */
  async function start() {
    await act({ type: 'getState' });
    const gen = actionGen;
    let r: Reply;
    try {
      r = await send({ type: 'sync' });
    } catch (e) {
      console.warn('[ProfNudge]', e);
      return;
    }
    if (actionGen !== gen) return;
    if (r.ok) notice = r.notice ?? r.state.syncNotice ?? null;
    if (r.state) render(r.state, true);
  }

  function dispose() {
    bottom.removeEventListener('focusout', onBottomFocusOut);
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (pendingUntrack) {
      clearTimeout(pendingUntrack.timer);
      pendingUntrack = null;
    }
  }

  return { render, start, dispose };
}

const appRoot = document.getElementById('app');
if (appRoot) {
  mountPopup(appRoot).start().catch(console.warn);
}
