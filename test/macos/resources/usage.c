#include <libproc.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

static void sample(pid_t pid, mach_timebase_info_data_t timebase) {
  struct rusage_info_v4 info = {0};
  if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&info)) {
    perror("proc_pid_rusage");
    exit(1);
  }
  double seconds = (info.ri_user_time + info.ri_system_time) * (double)timebase.numer / timebase.denom / 1e9;
  printf("%d %.9f %llu %llu %llu\n", pid, seconds, info.ri_phys_footprint, info.ri_resident_size,
         info.ri_lifetime_max_phys_footprint);
  pid_t children[128];
  int count = proc_listchildpids(pid, children, sizeof children);
  if (count < 0 || count >= 128) exit(1);
  for (int i = 0; i < count; ++i) sample(children[i], timebase);
}

int main(int argc, char **argv) {
  if (argc != 2 || atoi(argv[1]) <= 0) return 1;
  mach_timebase_info_data_t timebase;
  mach_timebase_info(&timebase);
  sample(atoi(argv[1]), timebase);
}
