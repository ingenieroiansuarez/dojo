import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
@Controller('v1')
class HealthController { @Get('health') health() { return {status:'ok', mode:'scaffold'}; } }
@Module({controllers:[HealthController]}) class AppModule {}
async function main(){ const app=await NestFactory.create(AppModule); await app.listen(Number(process.env.API_PORT ?? 3001), '127.0.0.1'); }
void main();
