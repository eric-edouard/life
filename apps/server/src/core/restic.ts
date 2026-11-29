// One fact about restic, read the same way by Life's backup and the voice server's snapshot.

// An older restic's words for a repository that isn't there; 0.17 on answers exit 10.
const NO_REPOSITORY = /repository does not exist|unable to open config file/i;

/**
 * Whether `restic cat config` found no repository at `RESTIC_REPOSITORY`: it has to be made (`restic init`) before the
 * first snapshot. Any other failure is a real one, kept and reported like the rest.
 */
export const isNoResticRepository = (code: number, stderr: string) =>
  code === 10 || NO_REPOSITORY.test(stderr);
