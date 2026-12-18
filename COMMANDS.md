Say what you want in ordinary words. For example: "Show me videos of wolves" or "Make a 12 second video from the selected clips."

You can also type a command exactly.

count_videos
Counts videos for a subject.
count_videos crows

show_videos
Shows videos already in the library for a subject.
show_videos wolves

search_pexels
Searches Pexels. The videos are not in the library until they are added. A maker name keeps only that person's footage.
search_pexels children on the beach
search_pexels dogs in the park maker="Kindel Media"

ingest
Adds the videos from the latest Pexels search to the library. The file stays where it was. On its own, this adds every result. A maker or a format keeps only those. ingest selected adds only the clips you picked.
ingest
ingest maker="Kindel Media" shape=16:9
ingest selected

analyze
Looks through the videos already listed for one thing the first pass did not record, such as birds. It asks before it looks. analyze selected looks through the clips you picked.
analyze birds
analyze birds selected

make_video
Makes a video from videos already in the library. The choice uses the stored scene, action, camera, and the seconds that match. The video is 15 seconds unless a length is named, and it uses four clips unless a count or a shot limit is named. A shot limit uses enough clips to fill that length, and no shot runs longer. collection uses the videos already listed. random shuffles them.
make_video children on the beach shot=2 seconds=30
make_video children on the beach
make_video children on the beach 10
make_video children on the beach seconds=10 count=10 random collection
make_video maker="Kindel Media"

make_cut
Makes a video from the clips you have selected, when those clips are already in the library. A clip that was only searched is left out.
The length is whatever you ask for, up to 10 minutes. Every ready clip is used, up to 60.
make_cut 12

voiceover
Writes a spoken line for the selected clips, or for the video already on screen. The line is shown first. Record it, or say yes. The recorded version appears as a new video with the voice, and the voice can be played on its own. A line you write is used as written.
voiceover about friendship and lasting memories
voiceover line="Friends return to this shore."

edit_cut
Opens the editor on the current video. A shot can be trimmed, moved, or removed from here too. Selected clips that are not already in the video can be added to the end.
edit_cut
edit_cut trim clip=2 edge=end by=-0.5
edit_cut move from=3 to=1
edit_cut remove clip=2
edit_cut add

sound_and_text
Turns the music on or off, or picks a track. Puts the subtitle (the voiceover text) on the picture, or takes it off while the voice stays. There is no subtitle unless you ask. The title can be taken off or put back. The shots stay as they are.
sound_and_text music=on
sound_and_text subtitle=on
sound_and_text title=off
sound_and_text heading="Sun-filled days by the beach"

show_preview
Shows the current video again as a fresh preview, with every change so far.
show_preview
sound_and_text music=wallpaper
sound_and_text music=off

project_settings
Opens the project settings: the property name, logo, where the logo sits, type, and theme.
project_settings

clear_history
Clears the conversation.
clear_history

commands
Shows this list.
commands
