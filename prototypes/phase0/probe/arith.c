#include <stdint.h>
volatile uint16_t u16a = 1234, u16b = 7; volatile uint32_t u32a = 100000, u32b = 3; volatile uint8_t u8a = 5, u8b = 9;
volatile uint16_t r16; volatile uint32_t r32; volatile uint8_t r8;
void t_mul16(void)  { r16 = u16a * u16b; }
void t_div10(void)  { r16 = u16a / 10; }
void t_mod10(void)  { r16 = u16a % 10; }
void t_divv(void)   { r16 = u16a / u16b; }
void t_mul8(void)   { r8 = u8a * u8b; }
void t_add32(void)  { r32 = u32a + u32b; }
void t_cmp32(void)  { r16 = u32a > u32b; }
void t_shl32(void)  { r32 = u32a << 8; }
void t_mul32(void)  { r32 = u32a * 10; }
void t_div32(void)  { r32 = u32a / 10; }
void main(void) {}
