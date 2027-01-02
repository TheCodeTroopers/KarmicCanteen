import { useRef } from 'react';
import { Calendar } from 'lucide-react';
import { formatAdminDate } from '../../utils/adminDate';
import './AdminDatePicker.css';

export default function AdminDatePicker({ value, onChange, min, disabled, label }) {
  const input = useRef(null);
  const display = formatAdminDate(value, 'DD/MM/YYYY');
  function openCalendar() {
    const picker = input.current;
    if (picker.showPicker) {
      try {
        picker.showPicker();
        return;
      } catch {
        // Some embedded browsers only open the native calendar on click.
      }
    }
    picker.focus();
    picker.click();
  }

  return (
    <div className="admin-date-picker">
      <button type="button" disabled={disabled} onClick={openCalendar}
        aria-label={`${label}, ${display}`}>
        <Calendar size={16} aria-hidden="true" />
        {display}
      </button>
      <input ref={input} type="date" value={value} min={min} disabled={disabled}
        aria-label={label} tabIndex={-1}
        onChange={event => event.target.value && onChange(event.target.value)} />
    </div>
  );
}
