using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Media;
using System.Runtime.InteropServices;
using System.Threading;

namespace VoiceScribe.Native
{
    // A real, silent playback session in a separate process. Only this process's
    // mixer level can be queried or changed through the test's input pipe.
    internal static class AudioDuckingProbe
    {
        static ISimpleAudioVolume FindVolume(int ownPid)
        {
            IMMDeviceCollection devices;
            ((IMMDeviceEnumerator)new MMDeviceEnumerator()).EnumAudioEndpoints(0, 1, out devices);
            uint deviceCount;
            devices.GetCount(out deviceCount);
            for (uint d = 0; d < deviceCount; d++)
            {
                IMMDevice device;
                devices.Item(d, out device);
                Guid iid = typeof(IAudioSessionManager2).GUID;
                try
                {
                    IAudioSessionManager2 manager;
                    device.Activate(ref iid, 23, IntPtr.Zero, out manager);
                    IAudioSessionEnumerator sessions;
                    manager.GetSessionEnumerator(out sessions);
                    int count;
                    sessions.GetCount(out count);
                    for (int i = 0; i < count; i++)
                    {
                        object session;
                        sessions.GetSession(i, out session);
                        int pid;
                        ((IAudioSessionControl2)session).GetProcessId(out pid);
                        if (pid == ownPid) return (ISimpleAudioVolume)session;
                    }
                }
                catch (COMException) { } // An unused endpoint may reject activation.
            }
            return null;
        }

        static int Main()
        {
            // 8 kHz, mono, signed 16-bit PCM. The data chunk is all zeros.
            var wave = new MemoryStream();
            var writer = new BinaryWriter(wave);
            writer.Write("RIFF".ToCharArray()); writer.Write(36 + 16000);
            writer.Write("WAVEfmt ".ToCharArray()); writer.Write(16); writer.Write((short)1);
            writer.Write((short)1); writer.Write(8000); writer.Write(16000);
            writer.Write((short)2); writer.Write((short)16);
            writer.Write("data".ToCharArray()); writer.Write(16000); writer.Write(new byte[16000]);
            wave.Position = 0;
            using (var player = new SoundPlayer(wave))
            {
                player.Load();
                player.PlayLooping();
                int pid = Process.GetCurrentProcess().Id;
                ISimpleAudioVolume volume;
                var timer = Stopwatch.StartNew();
                while ((volume = FindVolume(pid)) == null)
                {
                    if (timer.ElapsedMilliseconds > 4000) throw new Exception("Silent playback session was not found.");
                    Thread.Sleep(40);
                }
                string command;
                while ((command = Console.ReadLine()) != null)
                {
                    if (command != "read") volume.SetMasterVolume(float.Parse(command, CultureInfo.InvariantCulture), IntPtr.Zero);
                    float level;
                    volume.GetMasterVolume(out level);
                    Console.WriteLine(level.ToString("R", CultureInfo.InvariantCulture));
                }
            }
            return 0;
        }
    }
}
