# Prompt Optimizer

Turn a rough idea into a prompt you can test again. Compare how different models handle the same task, or write a visual prompt, generate an image or video, and revise it after seeing the result.

## Make your first comparison

1. Open Prompt Optimizer from Nimi Home. On the web, you can draft prompts and edit templates right away; when you are ready to run models or open your saved Nimi workspace, sign in to Nimi, connect to your main computer, and approve the initial connection request in Home when prompted.
2. In Nimi Center, choose a text model. For Arena, set a second text or image model under the matching comparison option. In **Task assignments**, choose which available model to use for evaluation, image analysis or video understanding.
3. In the user prompt workspace, enter “Write a text inviting my neighbors to a book club this weekend.” Pick an optimization template, start the rewrite, and read the resulting draft.
4. Test the original and revised prompts with the same model. Which invitation makes it easier to tell when to come, where to go, and how to reply? To compare models, open Arena, keep the prompt fixed, and choose a different available model in each column. Save a version you want to reuse to Favorites.

## Work with images and video

Describe the subject, scene, and action. Refine your prompt or use it to generate a result. The image workspace also accepts reference images. Supported inputs, aspect ratios, and video lengths depend on your chosen model. Media generation can take longer than a text rewrite.

## Drafts, history, and backups

If your browser loses its connection, you can keep editing the draft on the open page. Reconnect before closing the page to save your edits or run a model.

Nimi stores workspace records, history, favorites, and generated media on your main computer, in storage scoped to your account and app. The web app needs a connection to that computer to read them. A desktop development registration, an imported installation, and different app sources may each use a separate storage space. Before changing accounts, computers, or installation sources, select what to include in Data Management and download a backup. Download finished videos you want to keep separately.

Optimizing, evaluating, or generating sends the prompt, relevant context, and selected reference material through Nimi to the chosen model. A cloud model sends this material to its service. When you use a video URL to derive a prompt, the app fetches the video from that address before sending it to the chosen model. Browsing or searching Prompt Garden contacts the upstream prompt library. Optional cloud backups upload the data you choose to your configured storage service. A backup import code may contain storage credentials. Share it only with someone you trust.

If you run the upstream MCP tool yourself, its pairing link can request access to the web workspace. Review the requested permissions before approving. Closing the page or disconnecting from Nimi ends that connection.

## Source and support

Prompt Optimizer was created by linshenkx and the upstream contributors. This Nimi edition retains the GNU Affero General Public License v3.0. Report issues with the integration in the Nimi fork. [Upstream project](https://github.com/linshenkx/prompt-optimizer) · [Nimi source code](https://github.com/nimiplatform/prompt-optimizer/tree/nimi) · [Issue tracker](https://github.com/nimiplatform/prompt-optimizer/issues)
