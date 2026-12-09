import { useState } from 'react';

const planningSteps = [
  {
    id: 'strategy', title: 'Renstra & Corporate KPI', purpose: 'Set the direction',
    detail: 'Connect five-year strategic objectives to measurable annual targets and accountable divisions.',
  },
  {
    id: 'rkat', title: 'Annual RKAT', purpose: 'Build the annual plan',
    detail: 'Capture activities, expected outcomes, budgets, and collaborators. Review plans by division or across the organization and present activity narratives as slides.',
  },
  {
    id: 'projects', title: 'Project Management', purpose: 'Coordinate delivery',
    detail: 'Turn annual activities into project work. Track tasks, subtasks, dependencies, meetings, documents, risks, and decisions, with Gantt views by division or assignee.',
  },
] as const;

const timeline = [
  { title: 'Confirm requirements', team: 'IT', start: 1, end: 4 },
  { title: 'Prepare rollout', team: 'Operations', start: 4, end: 8 },
  { title: 'Brief service teams', team: 'Marketing', start: 4, end: 7 },
  { title: 'Evaluate rollout', team: 'Project team', start: 8, end: 10 },
];

export function MarketingArchitecturePreview() {
  const [selected, setSelected] = useState<typeof planningSteps[number]['id']>('projects');
  const step = planningSteps.find(item => item.id === selected) ?? planningSteps[2];

  return <div className="ca-landing-ea">
    <div className="ca-landing-ea-steps" role="group" aria-label="Explore the planning workflow">
      {planningSteps.map(item => (
        <button key={item.id} type="button" aria-pressed={item.id === selected} aria-controls="ca-ea-preview" onClick={() => setSelected(item.id)}>
          <span>{item.purpose}</span>
          <strong>{item.title}</strong>
        </button>
      ))}
    </div>
    <div className="ca-landing-preview ca-landing-ea-preview" id="ca-ea-preview" role="region" aria-label={step.title}>
      <div className="ca-landing-preview-head"><strong>{step.title}</strong><span>ILLUSTRATIVE PREVIEW</span></div>
      <p className="ca-landing-ea-description">{step.detail}</p>
      {selected === 'strategy' ? (
        <div className="ca-landing-ea-brief">
          <div><small>2027–2031 · Strategic objective</small><h3>Make it easier for patients to access care</h3></div>
          <div><small>2027 · Corporate KPI</small><h3>Digital appointment adoption</h3><p>Target 60% · IT & Operations</p></div>
        </div>
      ) : selected === 'rkat' ? (
        <div className="ca-landing-ea-brief">
          <div><small>Operations · Annual RKAT</small><h3>Improve the appointment process</h3><p>Track budget, milestones, and the expected impact on patient experience.</p></div>
          <div><small>Balanced Scorecard</small><h3>Patient & customer experience</h3><p>Review the plan alongside financial, process, and team outcomes.</p></div>
        </div>
      ) : (
        <table className="ca-landing-ea-gantt" aria-label="Illustrative Gantt for a digital appointment rollout">
          <thead><tr><th scope="col">Digital appointment rollout</th><th scope="col">Apr</th><th scope="col">May</th><th scope="col">Jun</th></tr></thead>
          <tbody>{timeline.map(({ title, team, start, end }) => (
            <tr key={title}>
              <th scope="row">{title}<small>{team}</small></th>
              <td colSpan={3}><div className="ca-landing-ea-gantt-track">
                <span role="img" aria-label={`${title} schedule`} style={{ gridColumn: `${start} / ${end}` }} />
              </div></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  </div>;
}
