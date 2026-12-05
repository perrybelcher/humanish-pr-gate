# Humanish™ UX & CRO PR Gate (`perrybelcher/humanish-pr-gate@v1`)

Run 6 parallel AI buyer personas across Desktop (`1440px`) and Mobile (`390px`) on every Pull Request preview URL, post a live Thermal Heatmap + Session Replay + FixPacket summary comment on the PR, and block merges on P0 blockers or low UX scores.

```yaml
- name: Humanish UX & CRO PR Gate
  uses: perrybelcher/humanish-pr-gate@v1
  with:
    url: ${{ steps.preview.outputs.url }}
    api-key: ${{ secrets.HUMANISH_API_KEY }}
    min-score: "85"
```
