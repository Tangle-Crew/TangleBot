const { ActionRowBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const http = require('./http');

const KC_APPROVAL_ERRORS = new Set([
  'This ending KC submission has no approved starting KC baseline yet.',
  'The latest approved KC baseline for this player is not a starting submission.',
  'Ending KC cannot be lower than the approved starting KC baseline.',
]);

async function handleSubmissionModeration(interaction) {
  const [, action, submissionId, cycle] = /^submission:(approve|reject|deny):([\da-f-]{36}):([\da-f-]{36})$/i
    .exec(interaction.customId) ?? [];
  const config = interaction.client.submissionConfig;
  if (!submissionId || !config?.enabled || !interaction.inGuild()
    || interaction.applicationId !== interaction.client.application?.id
    || interaction.message?.author?.id !== interaction.client.user?.id) {
    await interaction.reply({ content: 'This review action is unavailable.', flags: MessageFlags.Ephemeral });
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
    [result] = response.data ?? [];
  } catch (error) {
    const { code, message } = error.response?.data ?? {};
    if (code === 'P0001' && KC_APPROVAL_ERRORS.has(message)) {
      await interaction.editReply(message);
      return;
    }
    await interaction.editReply(code === '42501'
      ? 'This review is unavailable. Check that your Discord account is linked to an event manager and the message is current.'
      : 'The moderation request did not complete. Check the submission on the website.');
    return;
  }
  if (!['approved', 'rejected'].includes(result?.status)) {
    await interaction.editReply('Check the authoritative decision on the website.');
    return;
  }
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
        description: undefined, fields, image, color: result.status === 'approved' ? 0x22c55e : 0xef4444 }],
      components,
      allowedMentions: { parse: [] },
    });
  } catch {
    await interaction.editReply(`Submission ${result.status}. Discord could not refresh the review message.`);
  }
}

module.exports = { handleSubmissionModeration };
