const { ALERT_COLOR, SUCCESS_COLOR } = require('./embedColor');
const { ActionRowBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const http = require('./http');

const REVIEW_VALIDATION_ERRORS = new Set([
  'This ending KC submission has no approved starting KC baseline yet.',
  'The latest approved KC baseline for this player is not a starting submission.',
  'Ending KC cannot be lower than the approved starting KC baseline.',
  'That team has already completed this tile.',
  'This team already completed the challenge.',
  'Daily Challenge event must be active.',
  'Challenge tile has not been released.',
  'Completion predates release.',
]);
const SELF_REVIEW_ERROR = 'You cannot approve or reject your own submissions while Approve Own Images is enabled.';

async function completeDropTile(interaction, config, completionId) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let result;
  try {
    const response = await http.post(`${config.supabaseUrl}/rest/v1/rpc/complete_discord_drop_tile_with_details`, {
      _completion_id: completionId,
      _discord_id: interaction.user.id,
      _guild_id: interaction.guildId,
      _channel_id: interaction.channelId,
      _message_id: interaction.message.id,
    }, {
      headers: { apikey: config.supabaseServiceRoleKey, Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
        'Content-Type': 'application/json' },
      timeout: 10000,
    });
    [result] = Array.isArray(response.data) ? response.data : [];
    if (typeof result?.applied !== 'boolean' || typeof result.team_name !== 'string' || typeof result.tile_title !== 'string') {
      throw new Error('Unexpected completion result');
    }
  } catch (error) {
    const { code, message } = error.response?.data ?? {};
    console.warn('[Submission] Drop tile completion failed', {
      completionId, httpStatus: error.response?.status, code, errorName: error.name,
    });
    const reply = code === '42501'
      ? 'This completion is unavailable. Check that your Discord account is linked to an event manager and the message is current.'
      : code === 'P0001' && (message === 'This team no longer meets the drop requirements.' || REVIEW_VALIDATION_ERRORS.has(message))
        ? message
        : 'The tile completion could not be confirmed. Check the board or try again.';
    await interaction.editReply(reply);
    return;
  }

  await interaction.editReply(result.applied ? 'Tile completed for this team.' : 'This team already completed the tile.');
  const fields = [
    { name: 'Tile', value: result.tile_title.trim().slice(0, 256) || 'Unknown tile', inline: true },
    { name: 'Team', value: result.team_name.trim().slice(0, 256) || 'Unknown team', inline: true },
  ];
  if (Number.isFinite(result.points_awarded)) {
    fields.push({ name: 'Points Awarded', value: String(result.points_awarded), inline: true });
  }
  try {
    await interaction.message.edit({
      content: null,
      embeds: [{ title: 'Tile Completed', color: SUCCESS_COLOR, fields }],
      components: [{
        type: 1,
        components: [{ type: 2, style: 3, label: 'Completed', custom_id: interaction.customId, disabled: true }],
      }],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    console.warn('[Submission] Could not disable completion button', { completionId, errorName: error.name });
  }
}

async function handleSubmissionModeration(interaction) {
  const [, action, submissionId, cycle] = /^submission:(approve|reject|deny):([\da-f-]{36}):([\da-f-]{36})$/i
    .exec(interaction.customId) ?? [];
  const [, completionId] = /^submission:complete:([\da-f-]{36})$/i.exec(interaction.customId) ?? [];
  const config = interaction.client.submissionConfig;
  if ((!submissionId && !completionId) || !config?.enabled || !interaction.inGuild()
    || interaction.applicationId !== interaction.client.application?.id
    || interaction.message?.author?.id !== interaction.client.user?.id) {
    await interaction.reply({ content: 'This review action is unavailable.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (completionId) {
    if (interaction.isButton()) await completeDropTile(interaction, config, completionId);
    return;
  }

  if (action === 'reject' && interaction.isButton()) {
    const field = new TextInputBuilder()
      .setCustomId('reason')
      .setLabel('Rejection reason')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(1000);
    await interaction.showModal(new ModalBuilder()
      .setCustomId(`submission:deny:${submissionId}:${cycle}`)
      .setTitle('Deny submission')
      .addComponents(new ActionRowBuilder().addComponents(field)));
    return;
  }

  if ((action === 'approve' && !interaction.isButton()) || (action === 'deny' && !interaction.isModalSubmit())) return;
  const reason = action === 'deny' ? interaction.fields.getTextInputValue('reason').trim() : null;
  if (action === 'deny' && !reason) {
    await interaction.reply({ content: 'Enter a rejection reason.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const reviewLog = { submissionId, reviewMessageId: interaction.message.id, action: action === 'deny' ? 'reject' : 'approve' };
  let result;
  try {
    const response = await http.post(`${config.supabaseUrl}/rest/v1/rpc/moderate_discord_submission`, {
      _submission_id: submissionId,
      _cycle: cycle,
      _discord_id: interaction.user.id,
      _guild_id: interaction.guildId,
      _channel_id: interaction.channelId,
      _message_id: interaction.message.id,
      _action: action === 'deny' ? 'reject' : 'approve',
      _notes: reason,
    }, {
      headers: { apikey: config.supabaseServiceRoleKey, Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
        'Content-Type': 'application/json' },
      timeout: 10000,
    });
    [result] = Array.isArray(response.data) ? response.data : [];
  } catch (error) {
    const { code, message } = error.response?.data ?? {};
    console.warn('[Submission] Review failed', {
      ...reviewLog, httpStatus: error.response?.status, code, errorName: error.name,
    });
    if (code === '42501' && message === SELF_REVIEW_ERROR) {
      await interaction.editReply('This event blocks reviewing your own proof. Ask another event manager to review it.');
      return;
    }
    if (code === 'P0001' && REVIEW_VALIDATION_ERRORS.has(message)) {
      await interaction.editReply(message);
      return;
    }
    if (code === 'PGRST202') {
      await interaction.editReply('The Discord review function is unavailable in Supabase. Ask an administrator to check the deployment.');
      return;
    }
    await interaction.editReply(code === '42501'
      ? 'This review is unavailable. Check that your Discord account is linked to an event manager and the message is current.'
      : 'The moderation request did not complete. Check the submission on the website.');
    return;
  }
  if (!['approved', 'rejected'].includes(result?.status)) {
    console.warn('[Submission] Review returned no decision', reviewLog);
    await interaction.editReply('Check the authoritative decision on the website.');
    return;
  }
  console.log('[Submission] Review result', { ...reviewLog, status: result.status, applied: result.applied });
  await interaction.editReply(result.applied ? `Submission ${result.status}.` : `This submission was already ${result.status}.`);

  const original = interaction.message.embeds[0]?.toJSON();
  if (!original) return;
  // The review notifier uploads the proof under this name. Discord can return
  // it as an attachment even when the embed in the interaction has no image.
  const proof = interaction.message.attachments.find(attachment => /^proof\.(?:jpg|png|gif|webp)$/i.test(attachment.name));
  const imageUrl = proof?.url ?? original.image?.url;
  const image = imageUrl ? {
    // Discord refreshes unsigned attachment URLs used as embed images.
    url: imageUrl.replace(/^(https:\/\/cdn\.discordapp\.com\/attachments\/[^?]+)\?.*$/, '$1'),
  } : undefined;
  const fields = (original.fields ?? []).filter(field => !['Reviewed by', 'Reviewed at', 'Reason'].includes(field.name));
  if (result.applied) {
    fields.push({ name: 'Reviewed by', value: interaction.user.username });
    if (reason) fields.push({ name: 'Reason', value: reason });
  }
  if (result.reviewed_at) {
    fields.push({ name: 'Reviewed at', value: `<t:${Math.floor(Date.parse(result.reviewed_at) / 1000)}:F>` });
  }
  const components = interaction.message.components.map(row => ({
    type: 1,
    components: row.components.map(component => {
      const data = component.toJSON();
      return data.custom_id?.startsWith('submission:') ? { ...data, disabled: true } : data;
    }),
  }));
  try {
    await interaction.message.edit({
      embeds: [{ ...original, title: result.status === 'approved' ? 'Submission Approved' : 'Submission Rejected',
        description: undefined, fields, image, color: result.status === 'approved' ? SUCCESS_COLOR : ALERT_COLOR }],
      components,
      allowedMentions: { parse: [] },
    });
  } catch {
    await interaction.editReply(`Submission ${result.status}. Discord could not refresh the review message.`);
  }
}

module.exports = { handleSubmissionModeration };
