// Stand-in for scripts/upload_to_vector_store.py (run with node) so the Node side can be tested end to end.
let input = '';
process.stdin.setEncoding('utf8').on('data', (d) => (input += d)).on('end', () => {
  const payload = JSON.parse(input);
  console.error(`fake upload: ${payload.files.length} file(s), ${payload.deleteFileIds?.length ?? 0} to remove`);
  switch (payload.vectorStoreId) {
    case 'vs_crash':
      console.error('Traceback: boom');
      process.exit(3);
      break;
    case 'vs_garbage':
      process.stdout.write('not json');
      return;
    case 'vs_hang':
      setInterval(() => {}, 1000);
      return;
  }
  const created = !payload.vectorStoreId;
  const vectorStoreId = payload.vectorStoreId ?? 'vs_created';
  const results = payload.files.map((f) => ({
    path: f.path,
    name: f.name,
    status: f.name.includes('fail') ? 'failed' : 'uploaded',
    fileId: f.name.includes('fail') ? null : `file-${f.name}`,
    usageBytes: 100,
    estimatedChunks: 1,
    error: f.name.includes('fail') ? 'RuntimeError: nope' : null,
    echoed: {
      replaceFileId: f.replaceFileId ?? null,
      attributes: f.attributes ?? null,
      key: process.env.API_KEY,
      vectorStoreId: payload.vectorStoreId ?? null,
    },
  }));
  const output = { vectorStoreId, vectorStoreCreated: created, results };
  if (payload.deleteFileIds?.length) {
    output.removed = payload.deleteFileIds.filter((id) => !id.includes('omit')).map((fileId) =>
      fileId.includes('fail') ? { fileId, status: 'failed', error: 'RuntimeError: nope' } : { fileId, status: 'removed', error: null },
    );
  }
  process.stdout.write(JSON.stringify(output));
});
