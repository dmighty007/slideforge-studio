---
title: Presenting and recording
description: Prepare staged builds, live scientific objects, notes, a talk timer and a local recording.
---

# Presenting and recording

<p class="sf-page-lead">Reveal one idea at a time, keep your notes in front of you, and record the talk for those who could not come.</p>

## Build in steps

**Object animations** change something within a slide. **Slide transitions** change how the next slide arrives.

1. Select the object and use its motion settings.
2. Choose an automatic entrance or a click-triggered build.
3. Add emphasis, exits or supported motion paths where they help the explanation.
4. Rehearse the sequence in presentation mode.

A slide with animations has a step bar under the canvas. Choose **As the slide opens** or **After click 1** to see and arrange just what is on screen then; **All objects** shows everything at once. A slide whose objects replace each other starts at **As the slide opens**. To edit an object hidden at a step, select it in the layers list: it shows while selected. The bar only changes your view: the show and the saved deck stay the same.

A click during a motion does not make the object jump. It goes on from where it is to its next path, or finishes its own path if the click is for something else. The rest of the earlier click is shown at once, so the order stays.

Diagrams and bullet lists can be revealed progressively. Use the [animation showcase](../showcase/animations.md) to try the available kinds of motion.

<figure class="sf-figure">
<a class="sf-zoom" href="../../images/current/mechanism.webp"><img src="../../images/current/mechanism.webp" alt="A flowchart of ubiquitin tagging that splits into two outcomes" loading="lazy" width="1920" height="1080"></a>
<figcaption>This diagram can appear branch by branch, so each step gets its sentence.</figcaption>
</figure>

## Present with notes and live objects

<figure class="sf-figure"><a class="sf-zoom" href="../../images/current/presenter-view.webp"><img src="../../images/current/presenter-view.webp" alt="Presenter view: the current slide large on the left, the next slide and the notes on the right, with the elapsed time and the time on this slide" loading="lazy" width="2000" height="1250"></a>
<figcaption>The presenter view, opened with P. Put it on your own screen and the slides on the projector.</figcaption></figure>

The green play button starts the show. The arrow keys move through builds and slides, and ++esc++ returns to editing.

++p++ opens the **presenter view** with the current slide, the next one, your notes and two clocks. Molecules and embedded web pages show as empty boxes there. The audience sees them as usual. Use ++f++ to switch between fullscreen and a window while keeping the show open.

### Point and draw

- Press ++l++ for the laser or ++b++ for chalk. Press the same key again to put the tool away. The show menu (++m++) also has a spotlight.
- With chalk active, choose a colour and line width, then drag to draw or tap to leave a dot.
- Press ++e++ or select the eraser, then drag across the strokes you want to remove. Press ++e++ again to draw. **Clear** or ++x++ clears the current slide’s temporary marks.
- Use **Undo** or ++ctrl+z++ (Mac ++cmd+z++) to undo a stroke, an eraser pass or a clear.
- Switch to the laser to point at a drawing or an embedded viewer. Press ++l++ again to interact with the viewer. On touchscreens, turn off the tool to resume swiping between slides.

Each slide keeps its own marks while the show is running. In SlideHelix, press ++s++ or choose **Save Annotations** to keep the current slide’s marks in the deck. Ending the show discards unsaved marks. In the offline Web viewer, all new marks are temporary.

Native molecule and landscape controls remain available on the active slide. Their gestures are handled by the object rather than advancing the show. Landscape camera changes made during a talk are temporary; save the intended starting view in the editor.

[How live objects behave in a talk](scientific-objects.md)

## Use the timer

Press **T** during the show to show or hide the timer. Hiding it does not stop it. **Shift+T** pauses or resumes the clock.

Set a talk length with **Set Talk Length…** in the command palette (**Ctrl+K**) or the recording dialog to use a countdown. The setting is kept with the presentation. The timer is also available in presenter view.

## Record locally

Use **Record** beside the play button, or **R** while presenting. Choose the microphone and whether to include slide media audio, then follow the browser's capture prompt.

The show starts with a countdown. The recording can include the slides, builds, microphone and supported media audio. The result is offered as a local WebM download; it is not uploaded by the recorder.

++r++ pauses and resumes the recording and ++shift+r++ stops it; the pauses are left out of the video. [All the keys](../shortcuts.md#presenting)

In Chrome and Edge the video holds only the slides. Other browsers and the desktop app record the whole window, so hide the timer if it should not be in the picture. Without screen sharing, SlideHelix offers to record the sound only. The WebM file plays in Chrome, Edge, Firefox and VLC, and YouTube accepts it as it is. Make a short test recording before the real talk.

## A short rehearsal checklist

- Confirm which clicks reveal content and which advance the slide.
- Test the first frame, saved view and autoplay settings of live objects.
- Open presenter view and check the notes.
- Listen to a short recording if you will capture the talk.
- Open your exported fallback on the computer you will use.

[Export formats and limits](import-export.md) · [Desktop guide](../DESKTOP.md)
