import { useCallback, useEffect, useRef, useState } from 'react';
import { contactApi } from '../../api/contact.js';
import { message } from '../../store/toastStore';
import { contactPayload, formFromServer, schedulePayload, validateForm } from './contactScheduleModel.js';
import { loadContactCandidates, testDeliveryMessage } from './contactTargets.js';
import { tx } from '../../i18n/tx.js';

export function useContactSchedule() {
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [binding, setBinding] = useState(null);
  const [bindingBusy, setBindingBusy] = useState(false);
  const [candidates, setCandidates] = useState([]);
  const [candidateNotices, setCandidateNotices] = useState([]);
  const [candidatesLoading, setCandidatesLoading] = useState(true);
  const [error, setError] = useState('');
  const targetRevision = useRef(0);
  const apply = useCallback((contact, scheduleView) => {
    targetRevision.current++;
    setBinding(null);
    setSaved({ contact, schedule: scheduleView.schedule });
    setView(scheduleView);
    setForm(formFromServer(contact, scheduleView.schedule));
  }, []);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [contact, scheduleView] = await Promise.all([contactApi.getSettings(), contactApi.getSchedule()]);
      apply(contact.settings, scheduleView);
      setError('');
    } catch (loadError) {
      setError(loadError.message || tx('s.contact.useContactSchedule.1'));
    } finally {
      setLoading(false);
    }
  }, [apply]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    let active = true;
    // 候选读取独立于设置加载；一个平台失败不会挡住另一个平台或现有表单。
    void loadContactCandidates().then(result => {
      if (!active) return;
      setCandidates(result.candidates);
      setCandidateNotices(result.notices);
      setCandidatesLoading(false);
    });
    return () => { active = false; };
  }, []);
  const pristine = saved ? formFromServer(saved.contact, saved.schedule) : null;
  const dirty = Boolean(form && pristine) && JSON.stringify(form) !== JSON.stringify(pristine);
  const save = async event => {
    event.preventDefault();
    if (!form || saving || !dirty) return;
    const invalid = validateForm(form);
    if (invalid) { setError(invalid); return; }
    setSaving(true);
    try {
      const contact = await contactApi.saveSettings(contactPayload(form));
      const scheduleView = await contactApi.saveSchedule(schedulePayload(form));
      apply(contact.settings, scheduleView);
      setError('');
      message.success(tx('s.contact.useContactSchedule.2'));
    } catch (saveError) {
      setError(saveError.message || tx('s.contact.useContactSchedule.3'));
    } finally {
      setSaving(false);
    }
  };
  const sendTest = async () => {
    if (dirty || saving || testing || !saved?.contact.channel) return;
    setTesting(true);
    try {
      const result = await contactApi.sendTest();
      const report = ['sent', 'queued'].includes(result?.status) ? message.success : message.error;
      report(testDeliveryMessage(result?.status));
    } catch (testError) {
      message.error(testError.message || tx('s.contact.useContactSchedule.4'));
    } finally {
      setTesting(false);
    }
  };
  const createBinding = async () => {
    if (dirty || saving || bindingBusy || !saved?.contact.channel) return;
    const revision = targetRevision.current;
    setBindingBusy(true);
    setBinding(null);
    try {
      const result = await contactApi.createBinding();
      if (revision === targetRevision.current) {
        setBinding(result);
        setError('');
      }
    } catch (bindingError) {
      if (revision === targetRevision.current) setError(bindingError.message || tx('s.contact.useContactSchedule.5'));
    } finally {
      setBindingBusy(false);
    }
  };
  const updateTarget = (channel, chatId) => {
    targetRevision.current++;
    setBinding(null);
    setForm(current => ({ ...current, channel, chatId, userId: '' }));
  };
  return {
    binding, bindingBusy, candidates, candidateNotices, candidatesLoading, createBinding,
    dirty, error, form, loading, save, saved, saving, sendTest, testing, view,
    refreshBinding: () => { if (!dirty && !saving && !bindingBusy) void load(); },
    reset: () => { targetRevision.current++; setBinding(null); setForm(pristine); setError(''); },
    updateTarget,
    update: (field, value) => {
      if (field === 'channel') updateTarget(value, '');
      else if (field === 'chatId') updateTarget(form.channel, value);
      else setForm(current => ({ ...current, [field]: value }));
    },
  };
}
