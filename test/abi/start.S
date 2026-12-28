.text
.global _start
_start:
#if defined(__aarch64__)
    bl exercise
    mov x8, #93
    svc #0
#elif defined(__x86_64__)
    call exercise
    mov %eax, %edi
    mov $60, %eax
    syscall
#else
#error Unsupported Linux probe architecture
#endif
