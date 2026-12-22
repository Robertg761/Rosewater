import React, { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useDailyRefresh } from '../useDailyRefresh';
import { shareRecords, saveRecords } from '../exportRecords';
import Constants from 'expo-constants';
import * as db from '../db';
import * as notif from '../notifications';
import { checkForUpdate, updatesAvailable, UpdateInfo } from '../update';
import UpdateSheet from '../components/UpdateSheet';
import ReportIssueSheet from '../components/ReportIssueSheet';
import { font, Palette, R, S, themeOrder, themes, type } from '../theme';
import { useThemeControls, useThemedStyles, useTheme } from '../ThemeContext';
import {
  AnimatedIn,
  Card,
  haptic,
  Icon,
  IconBubble,
  PressableScale,
  PrimaryButton,
  ScreenHeader,
  SectionTitle,
} from '../components/ui';
import { appAlert } from '../components/dialog';

export default function SettingsScreen() {
  const { theme, setThemeKey } = useThemeControls();
  const styles = useThemedStyles(createStyles);
  const [washOn, setWashOn] = useState(db.getSetting('washReminderOn', '0') === '1');
  const [washDays, setWashDays] = useState(Number(db.getSetting('washReminderDays', '4')));
  const [vitaminOn, setVitaminOn] = useState(db.getSetting('vitaminReminderOn', '0') === '1');
  const [vitaminHour, setVitaminHour] = useState(Number(db.getSetting('vitaminReminderHour', '9')));
  const [trimOn, setTrimOn] = useState(db.getSetting('trimReminderOn', '0') === '1');
  const [trimWeeks, setTrimWeeks] = useState(Number(db.getSetting('trimReminderWeeks', '8')));
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [updateSheetOpen, setUpdateSheetOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [reportSheetOpen, setReportSheetOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState('');
  const [exporting, setExporting] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);

  // Observing the system must never restart its interval countdowns.
  const reconcile = useCallback(async () => {
    if (pending.current || !notif.remindersAvailable()) return;
    const request = ++generation.current;
    try {
      const { ids, allowed } = await notif.reminderStatus();
      if (request !== generation.current) return;
      const changes = [
        ['wash', setWashOn], ['vitamin', setVitaminOn], ['trim', setTrimOn],
      ] as const;
      let missing = false;
      for (const [kind, setOn] of changes) {
        const scheduled = ids.has(notif.reminders[kind].id);
        if (!scheduled && db.getSetting(kind + 'ReminderOn', '0') === '1') missing = true;
        setOn(scheduled);
      }
      setWarning(!allowed && ids.size ? 'Reminders are blocked. Enable notifications in Android settings.'
        : missing ? 'A reminder is inactive. Switch it on again to retry.' : '');
    } catch {
      if (request === generation.current) setWarning('Unable to verify reminder status. Check your notification settings.');
    }
  }, []);
  useDailyRefresh(reconcile);

  const change = async (kind: notif.Reminder, on: boolean, value: number) => {
    if (pending.current) return;
    const [wasOn, previous, setOn, setValue, key] = ({
      wash: [washOn, washDays, setWashOn, setWashDays, 'washReminderDays'],
      vitamin: [vitaminOn, vitaminHour, setVitaminOn, setVitaminHour, 'vitaminReminderHour'],
      trim: [trimOn, trimWeeks, setTrimOn, setTrimWeeks, 'trimReminderWeeks'],
    } as const)[kind];
    if (wasOn === on && value === previous) return;
    pending.current = true;
    generation.current++;
    setBusy(true);
    try {
      if (!notif.remindersAvailable()) {
        appAlert('Not available in preview', 'Use the installed Android app to set reminders.');
        return;
      }
      if (on && !(await notif.setupNotifications())) {
        appAlert('Notifications blocked', 'Allow notifications for Rosewater in Android settings.');
        return;
      }
      try {
        await notif.applyReminder(kind, on, value);
      } catch {
        try {
          await notif.applyReminder(kind, wasOn, previous);
          appAlert('Reminder unchanged', 'The change failed. The previous setting was restored.');
        } catch {
          appAlert('Check your reminder', 'The change and recovery could not be verified. Check Android permissions and try again.');
        }
        return;
      }
      db.setSetting(kind + 'ReminderOn', on ? '1' : '0');
      db.setSetting(key, String(value));
      setOn(on);
      setValue(value);
      haptic.tap();
    } catch {
      appAlert('Reminder error', 'Unable to save this setting. Check notifications and try again.');
    } finally {
      pending.current = false;
      setBusy(false);
      void reconcile();
    }
  };

  const exportData = async (mode: 'share' | 'records' | 'photos') => {
    if (exporting) return;
    setExporting(true);
    try {
      if (mode === 'share') await shareRecords();
      else {
        const folder = await saveRecords(mode === 'photos');
        appAlert('Export verified', `Saved in ${folder} in your chosen location.`);
      }
    } catch (error) {
      if (!/cancel/i.test(String(error))) appAlert('Export incomplete', String(error));
    } finally {
      setExporting(false);
    }
  };

  const version = Constants.expoConfig?.version ?? '1.0.0';

  const checkUpdates = async () => {
    if (!updatesAvailable()) {
      appAlert(
        'Not available in preview',
        'Update checks are disabled in the Expo Go preview. They will work in the installed app build.'
      );
      return;
    }
    haptic.tap();
    setCheckingUpdate(true);
    try {
      const info = await checkForUpdate();
      db.setSetting('lastUpdateCheckAt', String(Date.now()));
      if (info) {
        setUpdate(info);
        setUpdateSheetOpen(true);
      } else {
        appAlert('Up to date', `You're on the latest version (v${version}).`);
      }
    } catch (e) {
      appAlert('Check failed', 'Could not reach GitHub. Try again later.');
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Settings" subtitle="Make it yours" />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <AnimatedIn>
          <SectionTitle>Theme</SectionTitle>
          <Card style={{ paddingHorizontal: S.md }}>
            <View style={styles.themeRow}>
              {themeOrder.map((key) => {
                const t = themes[key];
                const active = theme.key === key;
                return (
                  <PressableScale
                    key={key}
                    scaleTo={0.9}
                    onPress={() => {
                      haptic.select();
                      setThemeKey(key);
                    }}
                    style={styles.themeItem}
                  >
                    <View
                      style={[
                        styles.swatch,
                        { backgroundColor: t.background, borderColor: active ? t.accent : theme.border },
                        active && { borderWidth: 2.5 },
                      ]}
                    >
                      <View style={[styles.swatchCard, { backgroundColor: t.card }]}>
                        <Icon name={t.icon} size={15} color={t.accent} />
                      </View>
                      <View style={[styles.swatchAccent, { backgroundColor: t.accent }]} />
                      {active && (
                        <View style={[styles.swatchCheck, { backgroundColor: t.accent }]}>
                          <Icon name="check" size={11} color={t.onAccent} />
                        </View>
                      )}
                    </View>
                    <Text
                      style={[
                        styles.themeLabel,
                        active && { color: theme.accent, fontFamily: font.bold },
                      ]}
                      numberOfLines={1}
                    >
                      {t.label}
                    </Text>
                  </PressableScale>
                );
              })}
            </View>
          </Card>
        </AnimatedIn>

        <AnimatedIn delay={60}>
          <SectionTitle style={{ marginTop: S.lg }}>Reminders</SectionTitle>
          {!!warning && <Text accessibilityLiveRegion="polite" style={styles.dataText}>{warning}</Text>}
          {busy && <Text accessibilityLiveRegion="polite" style={styles.dataText}>Checking schedule…</Text>}

          <ReminderCard
            busy={busy}
            icon="shower-head"
            title="Wash day"
            description="Repeats from when you set it, independent of wash logs."
            on={washOn}
            onToggle={on => change('wash', on, washDays)}
            stepperLabel={`Every ${washDays} day${washDays === 1 ? '' : 's'}`}
            onDecrement={() => change('wash', true, Math.max(1, washDays - 1))}
            onIncrement={() => change('wash', true, Math.min(21, washDays + 1))}
          />

          <ReminderCard
            busy={busy}
            icon="pill"
            title="Daily vitamins"
            description="One ping a day to check off your list."
            on={vitaminOn}
            onToggle={on => change('vitamin', on, vitaminHour)}
            stepperLabel={`At ${String(vitaminHour).padStart(2, '0')}:00`}
            onDecrement={() => change('vitamin', true, (vitaminHour + 23) % 24)}
            onIncrement={() => change('vitamin', true, (vitaminHour + 1) % 24)}
          />

          <ReminderCard
            busy={busy}
            icon="content-cut"
            title="Trim"
            description="Repeats from when you set it, independent of trim logs."
            on={trimOn}
            onToggle={on => change('trim', on, trimWeeks)}
            stepperLabel={`Every ${trimWeeks} weeks`}
            onDecrement={() => change('trim', true, Math.max(4, trimWeeks - 1))}
            onIncrement={() => change('trim', true, Math.min(16, trimWeeks + 1))}
          />
        </AnimatedIn>

        <AnimatedIn delay={120}>
          <SectionTitle style={{ marginTop: S.lg }}>Your data</SectionTitle>
          <Card>
            <View style={styles.dataRow}>
              <IconBubble name="shield-lock-outline" size={40} />
              <Text style={styles.dataText}>
                Exports include personal notes and medication history. Only share with someone you trust.
                JSON alone excludes pictures. Save a folder with photos for a portable copy.
              </Text>
            </View>
            <PrimaryButton
              label={exporting ? 'Exporting…' : 'Save records and photos'}
              icon="folder-outline"
              disabled={exporting}
              onPress={() => exportData('photos')}
              style={{ marginTop: S.lg }}
            />
            <PrimaryButton
              label="Export records (JSON)"
              icon="tray-arrow-up"
              variant="soft"
              disabled={exporting}
              onPress={() => appAlert('Export without photos?', 'Includes notes and medication history. Photos stay on this phone.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Save to folder', onPress: () => exportData('records') },
                { text: 'Share JSON', onPress: () => exportData('share') },
              ])}
              style={{ marginTop: S.sm }}
            />
          </Card>
        </AnimatedIn>

        <AnimatedIn delay={160}>
          <SectionTitle style={{ marginTop: S.lg }}>Help</SectionTitle>
          <Card>
            <View style={styles.dataRow}>
              <IconBubble name="bug-outline" size={40} />
              <Text style={styles.dataText}>
                Found something that is not working? Send a report directly to the Rosewater GitHub
                project.
              </Text>
            </View>
            <PrimaryButton
              label="Report an issue"
              icon="message-alert-outline"
              variant="soft"
              onPress={() => setReportSheetOpen(true)}
              style={{ marginTop: S.lg }}
            />
          </Card>
        </AnimatedIn>

        <AnimatedIn delay={200}>
          <SectionTitle style={{ marginTop: S.lg }}>Updates</SectionTitle>
          <Card>
            <View style={styles.dataRow}>
              <IconBubble name="rocket-launch-outline" size={40} />
              <Text style={styles.dataText}>
                New versions are published on GitHub. Check now, or the app will quietly look once a
                day.
              </Text>
            </View>
            <PrimaryButton
              label={checkingUpdate ? 'Checking…' : 'Check for updates'}
              icon="update"
              variant="soft"
              disabled={checkingUpdate}
              onPress={checkUpdates}
              style={{ marginTop: S.lg }}
            />
          </Card>
        </AnimatedIn>

        <AnimatedIn delay={240}>
          <Text style={styles.about}>Rosewater · v{version}</Text>
        </AnimatedIn>
      </ScrollView>

      <UpdateSheet
        info={update}
        visible={updateSheetOpen}
        onClose={() => setUpdateSheetOpen(false)}
      />
      <ReportIssueSheet visible={reportSheetOpen} onClose={() => setReportSheetOpen(false)} />
    </View>
  );
}

function ReminderCard({
  icon,
  title,
  description,
  on,
  busy,
  onToggle,
  stepperLabel,
  onDecrement,
  onIncrement,
}: {
  icon: string;
  title: string;
  description: string;
  on: boolean;
  busy: boolean;
  onToggle: (v: boolean) => void;
  stepperLabel: string;
  onDecrement: () => void;
  onIncrement: () => void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Card style={{ marginBottom: S.md }}>
      <View style={styles.reminderRow}>
        <IconBubble name={icon} size={40} color={on ? theme.accent : theme.textMuted} />
        <View style={styles.reminderBody}>
          <Text style={styles.reminderTitle}>{title}</Text>
          <Text style={styles.reminderDesc}>{description}</Text>
        </View>
        <Switch
          disabled={busy}
          accessibilityLabel={title}
          value={on}
          onValueChange={onToggle}
          trackColor={{ true: theme.accent, false: theme.borderStrong }}
          thumbColor={theme.dark && on ? theme.card : undefined}
        />
      </View>
      {on && (
        <AnimatedIn distance={6}>
          <View style={styles.stepperRow}>
            <PressableScale accessibilityLabel={`Decrease ${title}`} disabled={busy} onPress={onDecrement} scaleTo={0.85} hitSlop={6}>
              <View style={styles.stepperBtn}>
                <Icon name="minus" size={20} color={theme.accent} />
              </View>
            </PressableScale>
            <Text style={styles.stepperLabel}>{stepperLabel}</Text>
            <PressableScale accessibilityLabel={`Increase ${title}`} disabled={busy} onPress={onIncrement} scaleTo={0.85} hitSlop={6}>
              <View style={styles.stepperBtn}>
                <Icon name="plus" size={20} color={theme.accent} />
              </View>
            </PressableScale>
          </View>
        </AnimatedIn>
      )}
    </Card>
  );
}

const createStyles = (theme: Palette) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.background },
    content: { padding: S.lg, paddingTop: S.md, paddingBottom: S.xxl },

    themeRow: { flexDirection: 'row', justifyContent: 'space-between' },
    themeItem: { alignItems: 'center', width: 60 },
    swatch: {
      width: 52,
      height: 52,
      borderRadius: R.md,
      borderWidth: 1.5,
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
    },
    swatchCard: {
      width: 30,
      height: 24,
      borderRadius: 7,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 6,
    },
    swatchAccent: { position: 'absolute', bottom: 0, left: 0, right: 0, height: 11 },
    swatchCheck: {
      position: 'absolute',
      top: 3,
      right: 3,
      width: 16,
      height: 16,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
    },
    themeLabel: {
      ...type.caption,
      fontSize: 10.5,
      color: theme.textMuted,
      marginTop: 6,
      textAlign: 'center',
    },

    reminderRow: { flexDirection: 'row', alignItems: 'center' },
    reminderBody: { flex: 1, marginLeft: S.md, marginRight: S.sm },
    reminderTitle: { ...type.cardTitle, color: theme.text },
    reminderDesc: { ...type.small, color: theme.textMuted, marginTop: 1 },
    stepperRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: S.lg,
      marginTop: S.lg,
      paddingTop: S.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.border,
    },
    stepperBtn: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: theme.accentSofter,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepperLabel: {
      ...type.bodyStrong,
      fontFamily: font.bold,
      color: theme.text,
      minWidth: 130,
      textAlign: 'center',
    },

    dataRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.md },
    dataText: { ...type.small, color: theme.textMuted, flex: 1 },

    about: { ...type.caption, color: theme.textFaint, textAlign: 'center', marginTop: S.xl },
  });
