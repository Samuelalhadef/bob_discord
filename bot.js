const { Client, GatewayIntentBits, EmbedBuilder } = require("discord.js");
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
  AudioPlayerStatus,
} = require("@discordjs/voice");
const youtubedl = require("youtube-dl-exec");
const ffmpeg = require("ffmpeg-static");
const { createWriteStream } = require("fs");
const { promisify } = require("util");
const { pipeline } = require("stream");
const { spawn } = require("child_process");
require("dotenv").config();

const streamPipeline = promisify(pipeline);

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,
  ],
});

const queue = new Map();

client.on("ready", () => {
  console.log(`Connecté en tant que ${client.user.tag}`);
});

client.on("messageCreate", async (message) => {
  if (message.author.bot) return;
  if (!message.content.startsWith("!")) return;

  const serverQueue = queue.get(message.guild.id);
  const args = message.content.slice(1).trim().split(/ +/);
  const command = args.shift().toLowerCase();

  switch (command) {
    case "play":
      executePlay(message, serverQueue, args.join(" "));
      break;
    case "skip":
      skip(message, serverQueue);
      break;
    case "stop":
      stop(message, serverQueue);
      break;
  }
});

async function executePlay(message, serverQueue, url) {
  const voiceChannel = message.member.voice.channel;
  if (!voiceChannel) {
    return message.channel.send("Vous devez être dans un salon vocal!");
  }

  try {
    console.log("Récupération des informations de la vidéo...");
    const videoInfo = await youtubedl(url, {
      dumpSingleJson: true,
      noCheckCertificates: true,
      noWarnings: true,
      preferFreeFormats: true,
      addHeader: ["referer:youtube.com", "user-agent:Mozilla/5.0"],
    });

    const song = {
      title: videoInfo.title,
      url: videoInfo.url,
      audioUrl: videoInfo.formats.find(
        (format) =>
          format.acodec !== "none" && !format.format_note?.includes("DASH")
      )?.url,
    };

    if (!song.audioUrl) {
      throw new Error("Aucun format audio trouvé");
    }

    if (!serverQueue) {
      const queueConstruct = {
        textChannel: message.channel,
        voiceChannel: voiceChannel,
        connection: null,
        songs: [],
        player: null,
        playing: true,
      };

      queue.set(message.guild.id, queueConstruct);
      queueConstruct.songs.push(song);

      try {
        const connection = joinVoiceChannel({
          channelId: voiceChannel.id,
          guildId: message.guild.id,
          adapterCreator: message.guild.voiceAdapterCreator,
          selfDeaf: false,
          selfMute: false,
        });

        const player = createAudioPlayer({
          behaviors: {
            noSubscriber: NoSubscriberBehavior.Play,
          },
        });

        queueConstruct.connection = connection;
        queueConstruct.player = player;
        connection.subscribe(player);

        console.log("Démarrage de la lecture...");
        await play_song(message.guild.id, queueConstruct.songs[0]);
      } catch (err) {
        console.error("Erreur de connexion:", err);
        queue.delete(message.guild.id);
        return message.channel.send("Erreur lors de la connexion!");
      }
    } else {
      serverQueue.songs.push(song);
      return message.channel.send(
        `${song.title} a été ajouté à la file d'attente!`
      );
    }
  } catch (error) {
    console.error("Erreur dans executePlay:", error);
    return message.channel.send("Une erreur est survenue lors de la lecture!");
  }
}

async function play_song(guild, song) {
  const serverQueue = queue.get(guild);
  if (!song) {
    serverQueue.connection.destroy();
    queue.delete(guild);
    return;
  }

  try {
    console.log("Tentative de lecture de:", song.title);

    const ffmpegProcess = spawn(ffmpeg, [
      "-i",
      song.audioUrl,
      "-f",
      "s16le",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-loglevel",
      "error",
      "pipe:1",
    ]);

    const resource = createAudioResource(ffmpegProcess.stdout, {
      inputType: "raw",
      inlineVolume: true,
    });

    if (resource.volume) {
      resource.volume.setVolume(1.0);
    }

    serverQueue.player.on("error", (error) => {
      console.error("Erreur du lecteur:", error);
      serverQueue.songs.shift();
      play_song(guild, serverQueue.songs[0]);
    });

    serverQueue.player.on("stateChange", (oldState, newState) => {
      console.log(`État du lecteur: ${oldState.status} -> ${newState.status}`);
      if (newState.status === "idle") {
        serverQueue.songs.shift();
        play_song(guild, serverQueue.songs[0]);
      }
    });

    serverQueue.player.play(resource);
    serverQueue.textChannel.send(`🎵 En cours de lecture: **${song.title}**`);
  } catch (error) {
    console.error("Erreur dans play_song:", error);
    serverQueue.textChannel.send("Une erreur est survenue lors de la lecture!");
    serverQueue.songs.shift();
    play_song(guild, serverQueue.songs[0]);
  }
}

function skip(message, serverQueue) {
  if (!message.member.voice.channel) {
    return message.channel.send("Vous devez être dans un salon vocal!");
  }
  if (!serverQueue) {
    return message.channel.send("Il n'y a pas de musique à passer!");
  }
  serverQueue.player.stop();
  message.channel.send("⏭️ Musique passée!");
}

function stop(message, serverQueue) {
  if (!message.member.voice.channel) {
    return message.channel.send("Vous devez être dans un salon vocal!");
  }
  if (!serverQueue) {
    return message.channel.send("Il n'y a pas de musique à arrêter!");
  }
  serverQueue.songs = [];
  serverQueue.player.stop();
  message.channel.send("⏹️ Musique arrêtée!");
}

client.login(process.env.DISCORD_TOKEN);
