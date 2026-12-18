import { monthMessages } from "./copy/en-SG-month";

// The line above the plan in the combined Household view, which is read-only:
// it says why, and offers each person's own plan, where it can be changed
// ("Edit Ethan's plan"). Shown over both the plan tables and Plan Studio.
/**
 * @param {{ people?: Array<{ id: string, name: string }>, onEditPersonPlan: (personId: string) => void }} props
 */
export function HouseholdPlanHint({ people = [], onEditPersonPlan }) {
  return (
    <>
      <span className="household-plan-hint-text">{monthMessages.readOnlyCombinedHint}</span>
      {people.map((person) => (
        <button
          key={person.id}
          type="button"
          className="subtle-action household-plan-hint-link"
          data-edit-person-plan={person.id}
          onClick={() => onEditPersonPlan(person.id)}
        >
          {monthMessages.editPersonPlan(person.name)}
        </button>
      ))}
    </>
  );
}
