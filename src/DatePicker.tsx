import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { formatDate, formatTime, monthGrid, shiftMonth, todayString } from './travel';

const green = '#123b34';
const full: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' };
const weekdays = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** A field that opens a month calendar. Values are YYYY-MM-DD strings; '' means no date. */
export function DateField({ label, value, onChange, min, max, placeholder = 'Choose a date' }: {
  label: string; value: string; onChange: (value: string) => void; min?: string; max?: string; placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState('');
  // SafeAreaView can report zero insets inside a Modal on iOS; use the root provider's insets.
  const insets = useSafeAreaInsets();
  function show() {
    setMonth((value || (min && min > todayString() ? min : todayString())).slice(0, 7));
    setOpen(true);
  }
  const canBack = !min || shiftMonth(month, -1) >= min.slice(0, 7);
  const canForward = !max || shiftMonth(month, 1) <= max.slice(0, 7);
  return <View style={s.field}>
    <Text style={s.label}>{label}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={label + ': ' + (value ? formatDate(value, full) : 'not set')}
      onPress={show} style={s.input}>
      <Ionicons name="calendar-outline" size={18} color={green} />
      <Text style={value ? s.value : s.placeholder}>{value ? formatDate(value, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : placeholder}</Text>
    </Pressable>
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
      <Pressable style={[s.backdrop, { paddingTop: 16 + insets.top, paddingBottom: 16 + insets.bottom,
        paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right }]} onPress={() => setOpen(false)} accessibilityLabel="Close calendar">
        <View>
          <Pressable style={s.sheet} onPress={() => undefined}>
            <Text style={s.title}>{label}</Text>
            <View style={s.monthRow}>
              <Pressable accessibilityRole="button" accessibilityLabel="Previous month" disabled={!canBack}
                onPress={() => setMonth(m => shiftMonth(m, -1))} style={[s.arrow, !canBack && s.dim]}>
                <Ionicons name="chevron-back" size={20} color={green} />
              </Pressable>
              <Text style={s.month}>{month && formatDate(month + '-01', { month: 'long', year: 'numeric' })}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Next month" disabled={!canForward}
                onPress={() => setMonth(m => shiftMonth(m, 1))} style={[s.arrow, !canForward && s.dim]}>
                <Ionicons name="chevron-forward" size={20} color={green} />
              </Pressable>
            </View>
            <View style={s.week}>{weekdays.map((day, i) => <Text key={i} style={s.weekday}>{day}</Text>)}</View>
            {month && monthGrid(month).map((week, w) => <View style={s.week} key={w}>
              {week.map((date, d) => {
                if (!date) return <View key={d} style={s.cell} />;
                const disabled = Boolean(min && date < min || max && date > max);
                const chosen = date === value;
                return <Pressable key={d} disabled={disabled} accessibilityRole="button"
                  accessibilityState={{ selected: chosen, disabled }} accessibilityLabel={formatDate(date, full)}
                  onPress={() => { onChange(date); setOpen(false); }} style={s.cell}>
                  <View style={[s.day, chosen && s.dayOn, date === todayString() && !chosen && s.today]}>
                    <Text style={[s.dayText, chosen && s.dayTextOn, disabled && s.disabledText]}>{Number(date.slice(8))}</Text>
                  </View>
                </Pressable>;
              })}
            </View>)}
            <View style={s.footer}>
              {!!value && <Pressable accessibilityRole="button" onPress={() => { onChange(''); setOpen(false); }} style={s.link}>
                <Text style={s.linkText}>Clear</Text></Pressable>}
              <Pressable accessibilityRole="button" onPress={() => setOpen(false)} style={s.link}>
                <Text style={s.linkText}>Cancel</Text></Pressable>
            </View>
          </Pressable>
        </View>
      </Pressable>
    </Modal>
  </View>;
}

const hours = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
const minutes = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));
const hourLabel = (h: string) => formatTime(h + ':00').replace(/:00(?=\D|$)/, '');

/** A field that opens an hour-and-minute picker. Values are "HH:MM" (24-hour) strings; '' means no time. */
export function TimeField({ label, value, onChange, placeholder = 'Add a time' }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [hour, setHour] = useState('');
  const insets = useSafeAreaInsets();
  function show() { setHour(value ? value.slice(0, 2) : ''); setOpen(true); }
  return <View style={s.field}>
    <Text style={s.label}>{label}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={label + ': ' + (value ? formatTime(value) : 'not set')}
      onPress={show} style={s.input}>
      <Ionicons name="time-outline" size={18} color={green} />
      <Text style={value ? s.value : s.placeholder}>{value ? formatTime(value) : placeholder}</Text>
    </Pressable>
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
      <Pressable style={[s.backdrop, { paddingTop: 16 + insets.top, paddingBottom: 16 + insets.bottom,
        paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right }]} onPress={() => setOpen(false)} accessibilityLabel="Close time picker">
        <View>
          <Pressable style={s.sheet} onPress={() => undefined}>
            <Text style={s.title}>{label}</Text>
            <Text style={s.step}>{hour ? 'Minute' : 'Hour'}</Text>
            <View style={s.grid}>{(hour ? minutes : hours).map(part => {
              const chosen = hour ? value === hour + ':' + part : value.slice(0, 2) === part;
              const text = hour ? formatTime(hour + ':' + part) : hourLabel(part);
              return <Pressable key={part} accessibilityRole="button" accessibilityState={{ selected: chosen }} accessibilityLabel={text}
                onPress={() => { if (hour) { onChange(hour + ':' + part); setOpen(false); } else setHour(part); }}
                style={[s.slot, chosen && s.dayOn]}>
                <Text style={[s.slotText, chosen && s.dayTextOn]}>{text}</Text>
              </Pressable>;
            })}</View>
            <View style={s.footer}>
              {!!hour && <Pressable accessibilityRole="button" onPress={() => setHour('')} style={s.link}>
                <Text style={s.linkText}>Change hour</Text></Pressable>}
              {!!value && <Pressable accessibilityRole="button" onPress={() => { onChange(''); setOpen(false); }} style={s.link}>
                <Text style={s.linkText}>Clear</Text></Pressable>}
              <Pressable accessibilityRole="button" onPress={() => setOpen(false)} style={s.link}>
                <Text style={s.linkText}>Cancel</Text></Pressable>
            </View>
          </Pressable>
        </View>
      </Pressable>
    </Modal>
  </View>;
}

const s = StyleSheet.create({
  field: { gap: 5 }, label: { color: green, fontWeight: '700' },
  input: { minHeight: 46, borderWidth: 1, borderColor: '#cedbd0', backgroundColor: '#fff', borderRadius: 12, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  value: { color: '#193a32', fontSize: 16 }, placeholder: { color: '#64736e', fontSize: 16 },
  backdrop: { flex: 1, backgroundColor: 'rgba(10,30,25,0.45)', justifyContent: 'center', padding: 16 },
  sheet: { backgroundColor: '#fff', borderRadius: 20, padding: 16, gap: 6, width: '100%', maxWidth: 420, alignSelf: 'center' },
  title: { color: green, fontSize: 18, fontWeight: '800' },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: 4 },
  month: { color: '#193a32', fontSize: 16, fontWeight: '700' },
  arrow: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22, backgroundColor: '#ecf0e6' },
  dim: { opacity: 0.35 },
  week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', color: '#61736c', fontSize: 12, fontWeight: '700', paddingVertical: 4 },
  cell: { flex: 1, aspectRatio: 1, maxHeight: 48, alignItems: 'center', justifyContent: 'center' },
  day: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  dayOn: { backgroundColor: green }, today: { borderWidth: 1, borderColor: green },
  dayText: { color: '#193a32', fontSize: 15, fontWeight: '600' }, dayTextOn: { color: '#fff' }, disabledText: { color: '#b7c2bd' },
  footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 4 },
  step: { color: '#61736c', fontSize: 13, fontWeight: '700' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  slot: { width: '23%', minHeight: 44, borderRadius: 12, backgroundColor: '#ecf0e6', alignItems: 'center', justifyContent: 'center' },
  slotText: { color: '#193a32', fontSize: 14, fontWeight: '700' },
  link: { minHeight: 44, paddingHorizontal: 14, justifyContent: 'center' }, linkText: { color: green, fontWeight: '800' },
});
