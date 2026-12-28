const { EmbedBuilder } = require('discord.js');
const { DEFAULT_EMBED_COLOR } = require('./embedColor');
const { withFileLock, intEnv, formatNumber } = require('./common');
const { mentionOrName, postLeaderboard: postLeaderboardShared } = require('./leaderboard');
const highScoresDb = require('./highScoresDb');
const { databaseConfigured } = require('./commandAvailability');
const milestones = require('./milestones');

// The donation leaderboard post, the donation tiers and their roles. Donations are recorded by /bank.

// Highest tier first, so the first match is a total's highest tier. Tiers below it stack.
const DONATION_TIERS = [
  {
    name:      'Zenyte',
    threshold: intEnv('DONATION_ZENYTE_THRESHOLD', 1_000_000_000),
    roleEnv:   'DONATION_ZENYTE_ROLE_ID',
    emoji:     '<:Zenyte:1534398798384861214>',
  },
  {
    name:      'Onyx',
    threshold: intEnv('DONATION_ONYX_THRESHOLD', 600_000_000),
    roleEnv:   'DONATION_ONYX_ROLE_ID',
    emoji:     '<:Onyx:1534398660916543661>',
  },
  {
    name:      'Dragonstone',
    threshold: intEnv('DONATION_DRAGONSTONE_THRESHOLD', 300_000_000),
    roleEnv:   'DONATION_DRAGONSTONE_ROLE_ID',
    emoji:     '<:Dragonstone:1534398539201904700>',
  },
  {
    name:      'Diamond',
    threshold: intEnv('DONATION_DIAMOND_THRESHOLD', 150_000_000),
    roleEnv:   'DONATION_DIAMOND_ROLE_ID',
    emoji:     '<:Diamond:1534398533074157568>',
  },
  {
    name:      'Ruby',
    threshold: intEnv('DONATION_RUBY_THRESHOLD', 75_000_000),
    roleEnv:   'DONATION_RUBY_ROLE_ID',
    emoji:     '<:Ruby:1534398699961188533>',
  },
];

function highestTierFor(donated) {
  return DONATION_TIERS.find(t => donated >= t.threshold) || null;
}

// withFileLock key (not a file) serializing reading the totals and posting them.
const DONATION_LOCK_KEY = 'donations-board';

const formatGP = formatNumber;

const COINS_EMOJI = '<:coins:1534943128145105158>';
const HEADER_TITLE = `${COINS_EMOJI} How to Get on the Leaderboard ${COINS_EMOJI}`;
const EMBED_COLOR = DEFAULT_EMBED_COLOR;

// The donor's highest tier emoji, or '' if none.
function donorBadge(entry) {
  const tier = highestTierFor(entry.donated);
  return tier ? tier.emoji : '';
}

// Instructions embed shown above the leaderboard. The title is a "# " heading in the description
// so it renders larger than an embed title can.
function buildHeaderEmbed() {
  // Owner, Templar and Coordinator can all record donations with /bank.
  const roleIds = [process.env.OWNER_ROLE_ID, process.env.TEMPLAR_ROLE_ID, process.env.COORDINATOR_ROLE_ID]
    .map(id => id?.trim())
    .filter(Boolean);
  const staff = roleIds.length ? `staff (${roleIds.map(id => `<@&${id}>`).join(', ')})` : 'staff';

  return new EmbedBuilder()
    .setDescription(
      [
        `# ${HEADER_TITLE}`,
        '',
        `This is a list of donations to the clan! To make a donation, please reach out to ${staff} ` +
          'directly, or add straight to the clan coffer in the Clan Hall and send a screenshot of your ' +
          'donation to staff to get added or updated.',
      ].join('\n')
    )
    .setColor(EMBED_COLOR);
}

// The leaderboard heading shows the combined total.
function totalDonatedHeading(totalDonated) {
  return `${COINS_EMOJI} Total Donated: ${formatGP(totalDonated)} ${COINS_EMOJI}`;
}

function buildEmbeds(entries) {
  const header = buildHeaderEmbed();

  if (entries.length === 0) {
    return [
      header,
      new EmbedBuilder()
        .setDescription(`# ${totalDonatedHeading(0)}\n\nNo donations logged yet.`)
        .setColor(EMBED_COLOR),
    ];
  }

  const totalDonated = entries.reduce((sum, e) => sum + e.donated, 0);
  const heading = totalDonatedHeading(totalDonated);

  // entries is sorted highest first; the top donor gets "# ", everyone else "### ".
  const blocks = entries.map((entry, i) => {
    const badge = donorBadge(entry);
    const namePart = mentionOrName(entry);
    const line = badge
      ? `${badge} ${namePart} | **${formatGP(entry.donated)}**`
      : `${namePart} | **${formatGP(entry.donated)}**`;
    return i === 0 ? `# ${line}` : `### ${line}`;
  });

  const bodies = [];
  let current = '';
  for (const block of blocks) {
    const candidate = current ? `${current}\n${block}` : block;
    if (candidate.length > 3900) {
      bodies.push(current);
      current = block;
    } else {
      current = candidate;
    }
  }
  if (current) bodies.push(current);

  return [
    header,
    ...bodies.map((body) =>
      new EmbedBuilder()
        .setDescription(`# ${heading}\n\n${body}`)
        .setColor(EMBED_COLOR)
    ),
  ];
}

// Recognizes this leaderboard's messages: both embeds start with "# " and the coins emoji.
function isOwnLeaderboardMessage(embed) {
  return embed?.description?.startsWith(`# ${COINS_EMOJI}`);
}

async function postLeaderboard(guild, channelId, entries, botUserId) {
  return postLeaderboardShared(guild, channelId, entries, botUserId, {
    buildEmbeds,
    dataFile: 'donationhighscores_message.json',
    logPrefix: 'Bank',
    isOwnLeaderboardMessage,
    onDisplayNameChange: async (entry) => {
      try {
        await highScoresDb.updateDisplayName(entry);
      } catch (err) {
        console.error(`[Bank] Failed to persist refreshed display name for ${entry.discordId}:`, err);
      }
    },
  });
}

function sortedForDisplay(entries) {
  return entries
    .filter(e => e.donated > 0)
    .sort((a, b) => b.donated - a.donated || a.displayName.localeCompare(b.displayName));
}

// Reads the totals from the database and posts them. Serialized so posts land in write order.
function postFromDatabase(guild, channelId, botUserId) {
  return withFileLock(DONATION_LOCK_KEY, async () => {
    const entries = await highScoresDb.getDonations();
    await postLeaderboard(guild, channelId, sortedForDisplay(entries), botUserId);
  });
}

// Reposts the leaderboard from the database. Runs on startup, from /refreshboards and after a
// donation is recorded or voided. Returns false if the leaderboard isn't configured; errors are
// thrown to the caller.
async function refreshLeaderboard(client) {
  const channelId = process.env.DONATIONS_CHANNEL_ID;
  if (!channelId || !databaseConfigured()) return false;

  // Without it, fetch() returns every server instead of one and the post fails with a cryptic error.
  if (!process.env.CLAN_ID) throw new Error('CLAN_ID is not set, so the server to post in is unknown.');
  const guild = await client.guilds.fetch(process.env.CLAN_ID);
  await postFromDatabase(guild, channelId, client.user.id);
  return true;
}

// Records a change of highest donation tier as a milestone. A failure is logged, never shown.
async function recordTierMilestone(discordId, before, after, byDiscordId) {
  try {
    const milestone = milestones.tierMilestone(DONATION_TIERS, before, after);
    if (milestone) await highScoresDb.recordMilestones(discordId, [milestone], byDiscordId);
  } catch (err) {
    console.error(`[Bank] Failed to record the tier milestone for ${discordId}:`, err.message);
  }
}

// Grants the tier roles the new total qualifies for and removes the rest. Returns { tier } if the
// highest tier changed (tier null if none now), otherwise null.
async function syncDonationRoles(guild, discordId, previousDonated, newDonated) {
  const member = await guild.members.fetch(discordId).catch(() => null);
  if (!member) {
    console.warn(`[Bank] Could not fetch member ${discordId} to sync donation tier roles`);
    return null;
  }

  const highestIndex = DONATION_TIERS.findIndex(t => newDonated >= t.threshold);

  for (let i = 0; i < DONATION_TIERS.length; i++) {
    const tier = DONATION_TIERS[i];
    const roleId = process.env[tier.roleEnv];
    if (!roleId) continue;

    const role = guild.roles.cache.get(roleId);
    if (!role) {
      console.warn(`[Bank] ${tier.roleEnv} (${roleId}) not found in this guild`);
      continue;
    }

    const qualifies = highestIndex !== -1 && i >= highestIndex;
    const hasRole = member.roles.cache.has(roleId);

    if (qualifies && !hasRole) {
      await member.roles.add(role);
      console.log(`[Bank] Granted ${tier.name} donation role to ${member.user.tag}`);
    } else if (!qualifies && hasRole) {
      await member.roles.remove(role);
      console.log(`[Bank] Removed ${tier.name} donation role from ${member.user.tag}`);
    }
  }

  const prevTier = highestTierFor(previousDonated);
  const newTier = highestTierFor(newDonated);
  return prevTier?.name !== newTier?.name ? { tier: newTier } : null;
}

// After a member's total changed from before to after: reposts the leaderboard (if set up), records a
// tier milestone and syncs the tier roles. Never throws. Returns a line for the reply ('' if none).
async function afterDonationChange({ guild, botUserId, discordId, before, after, byDiscordId }) {
  const channelId = process.env.DONATIONS_CHANNEL_ID;
  if (channelId && guild) {
    try {
      await postFromDatabase(guild, channelId, botUserId);
    } catch (err) {
      console.error('[Bank] Failed to update leaderboard post after a donation change:', err.message);
    }
  }
  await recordTierMilestone(discordId, before, after, byDiscordId);
  if (!guild) return '';
  try {
    const change = await syncDonationRoles(guild, discordId, before, after);
    if (!change) return '';
    return change.tier
      ? `<@${discordId}> is now at the **${change.tier.name}** donation tier — roles updated.`
      : `<@${discordId}> dropped below every donation tier and lost their tier role(s).`;
  } catch (err) {
    console.error(`[Bank] Failed to sync donation tier roles for ${discordId}:`, err.message);
    return '';
  }
}

module.exports = {
  DONATION_TIERS,
  refreshLeaderboard,
  afterDonationChange,
  _internal: { buildHeaderEmbed },
};
