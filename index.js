const {
  Client,
  GatewayIntentBits,
  Partials,
  SlashCommandBuilder,
  REST,
  Routes,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags
} = require('discord.js');
const axios = require('axios');
const express = require('express');
const fs = require('fs');
const path = require('path');

// ======================
// CONFIG (set these as environment variables, e.g. in Railway)
// ======================
// DISCORD_TOKEN       - bot token
// CLIENT_ID           - bot application ID
// OFFICER_CHANNEL_ID  - channel where invite alerts are posted
// CLAN_ROLE_ID        - (optional) ID of the clan member role
// CLAN_ROLE_NAME      - (optional) name of the role, used if CLAN_ROLE_ID is not set. Default: "Clan Member"
// DATA_DIR            - (optional) folder to store linked accounts. Point this at a Railway volume so links survive redeploys.
const CLAN_ROLE_ID = process.env.CLAN_ROLE_ID || null;
const CLAN_ROLE_NAME = process.env.CLAN_ROLE_NAME || 'Clan Member';
const OFFICER_CHANNEL_ID = process.env.OFFICER_CHANNEL_ID;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DATA_FILE = path.join(DATA_DIR, 'links.json');

// ======================
// DISCORD CLIENT
// ======================
// NOTE: GuildMembers is a privileged intent. Turn on "Server Members Intent"
// in the Discord Developer Portal -> your app -> Bot, or the bot can't see role changes.
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
  partials: [Partials.GuildMember]
});

// ======================
// KEEP ALIVE SERVER (RAILWAY)
// ======================
const app = express();
app.get('/', (req, res) => res.send('Bot is running'));
app.listen(process.env.PORT || 3000, () => console.log('Web server ready'));

// ======================
// SAFETY HANDLERS (PREVENT CRASHES)
// ======================
process.on('unhandledRejection', (err) => console.error('Unhandled Rejection:', err));
process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));

// ======================
// LINKED ACCOUNTS STORAGE
// ======================
// Shape: { "<discordUserId>": { robloxId, robloxName, alertPending } }
let links = {};

function loadLinks() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      links = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    }
  } catch (err) {
    console.error('Could not read links file:', err.message);
    links = {};
  }
}

function saveLinks() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(links, null, 2));
  } catch (err) {
    console.error('Could not save links file:', err.message);
  }
}

loadLinks();

// ======================
// ROBLOX: USER LOOKUP
// ======================
async function getRobloxUser(username) {
  try {
    const res = await axios.post('https://users.roblox.com/v1/usernames/users', {
      usernames: [username],
      excludeBannedUsers: true
    });
    const user = res.data?.data?.[0];
    return user ? { id: user.id, name: user.name, displayName: user.displayName } : null;
  } catch (err) {
    console.error('Username lookup error:', err.message);
    return null;
  }
}

async function getUserId(username) {
  const user = await getRobloxUser(username);
  return user ? user.id : null;
}

// ======================
// CLAN ROLE HELPERS
// ======================
function isClanRole(role) {
  if (CLAN_ROLE_ID) return role.id === CLAN_ROLE_ID;
  return role.name.toLowerCase() === CLAN_ROLE_NAME.toLowerCase();
}

function hasClanRole(member) {
  return member.roles.cache.some(isClanRole);
}

// Post an "invite this person" alert in the officer channel
async function sendOfficerAlert(member, link) {
  if (!OFFICER_CHANNEL_ID) {
    console.error('OFFICER_CHANNEL_ID is not set, cannot post invite alert');
    return false;
  }

  const channel = await client.channels.fetch(OFFICER_CHANNEL_ID).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.error('Officer channel not found or not a text channel');
    return false;
  }

  const profileUrl = `https://www.roblox.com/users/${link.robloxId}/profile`;

  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle('⚔️ New clan member to invite')
    .setDescription(
      `${member} just got the clan member role.\n` +
      `Invite them to the Blade Ball clan in-game.`
    )
    .addFields(
      { name: 'Roblox username', value: `\`${link.robloxName}\``, inline: true },
      { name: 'Roblox profile', value: `[Open profile](${profileUrl})`, inline: true }
    )
    .setThumbnail(member.user.displayAvatarURL())
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`clan_invited:${member.id}`)
      .setLabel('Invited ✅')
      .setStyle(ButtonStyle.Success)
  );

  await channel.send({ embeds: [embed], components: [row] });
  return true;
}

async function dmMember(member, text) {
  try {
    await member.send(text);
  } catch {
    // Member has DMs closed, nothing we can do
  }
}

// Called when someone gets the clan role
async function handleClanRoleAdded(member) {
  const link = links[member.id];

  if (link) {
    const sent = await sendOfficerAlert(member, link);
    link.alertPending = !sent;
    saveLinks();
    await dmMember(
      member,
      `🎉 You got the **clan member** role in **${member.guild.name}**!\n` +
      `An officer will invite **${link.robloxName}** to the Blade Ball clan soon. Keep an eye out for the invite in-game.`
    );
  } else {
    // Not linked yet: remember they need an alert, ask them to link
    links[member.id] = { robloxId: null, robloxName: null, alertPending: true };
    saveLinks();
    await dmMember(
      member,
      `🎉 You got the **clan member** role in **${member.guild.name}**!\n` +
      `To get your Blade Ball clan invite, run \`/link <your roblox username>\` in the server.`
    );
  }
}

// ======================
// SLASH COMMANDS
// ======================
const usernameOption = (o) =>
  o.setName('username').setDescription('Roblox username').setRequired(true);

const commands = [
  new SlashCommandBuilder()
    .setName('link')
    .setDescription('Link your Roblox account so you can get a clan invite')
    .addStringOption(usernameOption),

  new SlashCommandBuilder()
    .setName('profile')
    .setDescription('Get Roblox profile')
    .addStringOption(usernameOption),

  new SlashCommandBuilder()
    .setName('friends')
    .setDescription('Get Roblox friends')
    .addStringOption(usernameOption),

  new SlashCommandBuilder()
    .setName('followers')
    .setDescription('Get Roblox followers')
    .addStringOption(usernameOption),

  new SlashCommandBuilder()
    .setName('limiteds')
    .setDescription('Get Roblox limiteds')
    .addStringOption(usernameOption),

  new SlashCommandBuilder()
    .setName('outfits')
    .setDescription('Get Roblox outfits')
    .addStringOption(usernameOption)
].map((c) => c.toJSON());

// ======================
// REGISTER COMMANDS
// ======================
const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

(async () => {
  try {
    await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: commands });
    console.log('Slash commands registered');
  } catch (err) {
    console.error(err);
  }
})();

// ======================
// BOT READY
// ======================
client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  // Cache all members so we can compare old vs new roles reliably
  for (const guild of client.guilds.cache.values()) {
    await guild.members.fetch().catch((err) =>
      console.error(`Could not fetch members for ${guild.name}:`, err.message)
    );
  }
});

// ======================
// ROLE WATCHER
// ======================
client.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    // If the old member wasn't cached we can't tell what changed
    if (oldMember.partial) return;
    if (!hasClanRole(oldMember) && hasClanRole(newMember)) {
      await handleClanRoleAdded(newMember);
    }
  } catch (err) {
    console.error('Role watcher error:', err);
  }
});

// ======================
// /link
// ======================
async function handleLink(interaction) {
  const username = interaction.options.getString('username');
  const user = await getRobloxUser(username);

  if (!user) {
    return interaction.reply({ content: '❌ Roblox user not found', flags: MessageFlags.Ephemeral });
  }

  const existing = links[interaction.user.id];
  const needsAlert = existing?.alertPending || false;

  links[interaction.user.id] = { robloxId: user.id, robloxName: user.name, alertPending: needsAlert };
  saveLinks();

  let extra = '';
  const member = interaction.member;

  // They already have the role and were waiting on a link -> alert officers now
  if (member && hasClanRole(member) && needsAlert) {
    const sent = await sendOfficerAlert(member, links[interaction.user.id]);
    if (sent) {
      links[interaction.user.id].alertPending = false;
      saveLinks();
      extra = '\nOfficers have been told to invite you to the Blade Ball clan.';
    }
  }

  return interaction.reply({
    content: `✅ Linked to Roblox account **${user.name}**.${extra}`,
    flags: MessageFlags.Ephemeral
  });
}

// ======================
// "Invited ✅" BUTTON
// ======================
async function handleInvitedButton(interaction) {
  const embed = EmbedBuilder.from(interaction.message.embeds[0])
    .setColor(0x2ecc71)
    .setTitle('✅ Invited to the clan')
    .setFooter({ text: `Invited by ${interaction.user.tag}` });

  await interaction.update({ embeds: [embed], components: [] });
}

// ======================
// INTERACTION HANDLER
// ======================
client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isButton()) {
      if (interaction.customId.startsWith('clan_invited:')) {
        return handleInvitedButton(interaction);
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    if (interaction.commandName === 'link') {
      return handleLink(interaction);
    }

    const username = interaction.options.getString('username');
    const userId = await getUserId(username);

    if (!userId) {
      return interaction.reply({ content: '❌ User not found', flags: MessageFlags.Ephemeral });
    }

    // 👤 PROFILE
    if (interaction.commandName === 'profile') {
      const res = await axios.get(`https://users.roblox.com/v1/users/${userId}`);
      return interaction.reply({
        embeds: [{
          title: res.data.displayName,
          description: res.data.description || 'No bio',
          footer: { text: `User ID: ${userId}` }
        }]
      });
    }

    // 👥 FRIENDS
    if (interaction.commandName === 'friends') {
      const res = await axios.get(`https://friends.roblox.com/v1/users/${userId}/friends`).catch(() => null);
      const friends = res?.data?.data || [];
      const list = friends.slice(0, 10).map((f) => f.name).join(', ');
      return interaction.reply(`👥 Friends: ${list || 'None'}`);
    }

    // 👣 FOLLOWERS
    if (interaction.commandName === 'followers') {
      const res = await axios.get(`https://friends.roblox.com/v1/users/${userId}/followers/count`).catch(() => null);
      const count = res?.data?.count ?? 0;
      return interaction.reply(`👣 Followers: ${count}`);
    }

    // 🧢 LIMITEDS
    if (interaction.commandName === 'limiteds') {
      const res = await axios.get(`https://inventory.roblox.com/v1/users/${userId}/assets/collectibles`).catch(() => null);
      const items = res?.data?.data || [];
      const limiteds = items.slice(0, 10).map((i) => i.name).join(', ');
      return interaction.reply(`🧢 Limiteds: ${limiteds || 'None'}`);
    }

    // 🎭 OUTFITS
    if (interaction.commandName === 'outfits') {
      const res = await axios.get(`https://avatar.roblox.com/v2/avatar/users/${userId}/outfits`).catch(() => null);
      const outfits = res?.data?.data || [];
      const list = outfits.slice(0, 10).map((o) => o.name).join(', ');
      return interaction.reply(`🎭 Outfits: ${list || 'None'}`);
    }
  } catch (err) {
    console.error(err);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      return interaction.reply({ content: '❌ Something went wrong', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

// ======================
// LOGIN
// ======================
client.login(process.env.DISCORD_TOKEN);
