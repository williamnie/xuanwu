import { agentProfileOptionLabel, groupedAvailableAgentProfiles, unavailableSelectedAgentProfile } from '../utils/codeAgents.js';
import { tx } from '../i18n/tx.js';

// catalog 接受本机或项目节点目录，分组与不可用选择始终使用同一目录。
export default function AgentProfileSelectOptions({ catalog, profiles, selectedProfileID }) {
  const unavailable = unavailableSelectedAgentProfile(selectedProfileID, profiles, catalog);
  return (
    <>
      {unavailable ? (
        <optgroup label={tx('s.components.AgentProfileSelectOptions.1')}>
          <option disabled value={unavailable.id}>
            {unavailable.providerLabel} · {unavailable.name} {tx('s.components.AgentProfileSelectOptions.2')}</option>
        </optgroup>
      ) : null}
      {groupedAvailableAgentProfiles(profiles, catalog).map(group => (
        <optgroup key={group.provider} label={group.label}>
          {group.profiles.map(profile => (
            <option key={profile.id} value={profile.id}>
              {agentProfileOptionLabel(profile, catalog)}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}
