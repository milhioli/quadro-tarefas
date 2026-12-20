import { DAY_SHORT_NAMES, dayName } from '@quadro/shared';
import { useId } from 'react';
import type { RepeatChoice } from '../lib/repeat';

export interface RepeatDaysProps {
  /** Os outros dias da semana, com quem já ocupa a faixa em cada um. */
  choices: readonly RepeatChoice[];
  /** Dias marcados. */
  value: readonly number[];
  onChange: (days: number[]) => void;
}

function toggle(value: readonly number[], day: number, checked: boolean): number[] {
  const rest = value.filter((d) => d !== day);
  return checked ? [...rest, day].sort((a, b) => a - b) : rest;
}

/**
 * "Repetir também em": um checkbox por dia. Cada dia marcado ganha uma cópia
 * independente da tarefa no mesmo horário e com a mesma duração. Um dia em
 * que a faixa já está ocupada fica desabilitado; o servidor confere de novo (409).
 */
export function RepeatDays({ choices, value, onChange }: RepeatDaysProps) {
  const hintId = useId();
  return (
    <fieldset className="repeat-days" aria-describedby={hintId}>
      <legend className="field__label">Repetir também em</legend>
      <p id={hintId} className="field__sublabel repeat-days__hint">
        Cria uma cópia no mesmo horário em cada dia marcado.
      </p>
      <div className="repeat-days__options">
        {choices.map((choice) => {
          const busy = choice.occupant !== undefined;
          const name = dayName(choice.day);
          return (
            <label
              key={choice.day}
              className={busy ? 'repeat-day repeat-day--busy' : 'repeat-day'}
              title={busy ? `Ocupado: ${choice.occupant?.title ?? ''}` : undefined}
            >
              <input
                type="checkbox"
                className="repeat-day__input"
                checked={!busy && value.includes(choice.day)}
                disabled={busy}
                onChange={(event) => onChange(toggle(value, choice.day, event.target.checked))}
              />
              <span className="repeat-day__chip" aria-hidden="true">
                {DAY_SHORT_NAMES[choice.day]}
              </span>
              <span className="visually-hidden">
                {busy ? `${name} (ocupado: ${choice.occupant?.title ?? ''})` : name}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
