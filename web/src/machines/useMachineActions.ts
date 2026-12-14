import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm, useNotify } from '@pd/ui';
import { loadPlaceTree, type Placement } from '@pd/machines';
import { api, type MachineOut } from '../api/client';
import { localizeError } from '../api/errors';
import { useAuth } from '../auth/useAuth';
import { useMachinesData } from './MachinesContext';

/** What can be done with the account's machines. All but forgetting one's own
 *  password is for administrators: the server refuses anyone else. */
export function useMachineActions() {
  const { t } = useTranslation('machines');
  const { accessToken, role } = useAuth();
  const { patch, drop, refresh } = useMachinesData();
  const { notify } = useNotify();
  const confirm = useConfirm();
  const isAdmin = role === 'admin';

  return useMemo(() => {
    const call = <T,>(run: (token: string) => Promise<T>): Promise<T> =>
      accessToken ? run(accessToken) : Promise.reject(new Error('signed out'));
    const ask = (title: string, message: string, confirmLabel: string) =>
      confirm({ title, message, confirmLabel, cancelLabel: t('notify:cancel'), tone: 'danger' });
    /** Says what went wrong, and looks again: the list may be why. */
    const tell = (title: string, e: unknown) => {
      notify.error(title, { detail: localizeError(e) });
      void refresh();
    };

    return {
      isAdmin,
      // No word of success for these two: the machine leaves the list.
      async approve(m: MachineOut) {
        try {
          await call(token => api.machines.approve(token, m.id));
          patch(m.id, { approval_status: 'approved' });
        } catch (e) { tell(t('notify:machines.approveFailed'), e); }
      },
      async deny(m: MachineOut) {
        const ok = await ask(t('notify:confirm.denyMachineTitle'), t('notify:confirm.denyMachineMessage', { name: m.name, peerId: m.peer_id }), t('notify:confirm.denyMachineAction'));
        if (!ok) return;
        try {
          await call(token => api.machines.deny(token, m.id));
          patch(m.id, { approval_status: 'denied' });
        } catch (e) { tell(t('notify:machines.denyFailed'), e); }
      },
      async remove(m: MachineOut) {
        const ok = await ask(t('notify:confirm.deleteMachineTitle'), t('machines:delete.confirm', { name: m.name, peerId: m.peer_id }), t('notify:confirm.deleteMachineAction'));
        if (!ok) return;
        try {
          await call(token => api.machines.remove(token, m.id));
          drop([m.id]);
          notify.success(t('notify:machines.deleted'));
        } catch (e) { tell(t('notify:machines.deleteFailed'), e); }
      },
      /** Exactly these, whatever the list holds by the time it is confirmed. */
      async removeAll(category: 'inactive' | 'uninstalled', ids: string[]) {
        const ok = await ask(t('machines:delete.allTitle'), t('machines:delete.allConfirm', { count: ids.length }), t('notify:confirm.deleteMachineAction'));
        if (!ok) return;
        try {
          const { deleted } = await call(token => api.machines.cleanup(token, category, ids));
          drop(deleted);
          // The server checks each one again; a machine that came back
          // meanwhile is left alone, and that is worth saying.
          const skipped = ids.length - deleted.length;
          notify.success(t('notify:machines.deletedMany', { count: deleted.length }), {
            detail: skipped > 0 ? t('notify:machines.skippedMany', { count: skipped }) : undefined,
          });
          if (skipped > 0) void refresh();
        } catch (e) { tell(t('notify:machines.deleteFailed'), e); }
      },
      // The details panel says when these fail.
      loadPlaces: () => call(token => loadPlaceTree({
        companies: () => api.companies.list(token),
        locations: id => api.locations.list(token, id),
        groups: id => api.groups.list(token, id),
      })),
      async rename(id: string, name: string) {
        const saved = await call(token => api.machines.rename(token, id, name));
        patch(id, { name: saved.name });
      },
      async place(id: string, to: Placement) {
        const { company_id, location_id, group_id, group_name } = await call(token => api.placement.set(token, id, to));
        patch(id, { company_id, location_id, group_id, group_name });
        // The place may be one nobody pointed at before: its name is needed.
        void refresh();
      },
      async savePassword(id: string, password: string) {
        await call(token => api.machines.saveSavedPassword(token, id, password));
        patch(id, { has_saved_password: true });
      },
      async forgetPassword(id: string) {
        await call(token => api.machines.clearSavedPassword(token, id));
        patch(id, { has_saved_password: false });
      },
      async setAutoUpdate(id: string, on: boolean) {
        const { auto_update } = await call(token => api.machines.setUpdatePolicy(token, id, { auto_update: on }));
        patch(id, { auto_update });
      },
      async setInterval(id: string, interval: string) {
        const { update_check_interval } = await call(token => api.machines.setUpdatePolicy(token, id, { update_check_interval: interval }));
        patch(id, { update_check_interval });
      },
    };
  }, [accessToken, isAdmin, patch, drop, refresh, notify, confirm, t]);
}
