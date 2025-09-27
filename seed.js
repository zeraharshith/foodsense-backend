const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const bcrypt = require('bcrypt');
async function main(){
  const pw = await bcrypt.hash('Demo@123',10);
  const u = await prisma.user.create({ data: { name: 'Demo Shop', email: 'demo@foodsense.com', password: pw, trialEndsAt: new Date(Date.now() + 14*24*60*60*1000) } });
  await prisma.inventory.createMany({ data: [
    { name: 'Apples', quantity:50, costPrice:20, sellPrice:30, userId: u.id },
    { name: 'Milk Pack', quantity:30, costPrice:25, sellPrice:35, userId: u.id },
    { name: 'Bread', quantity:20, costPrice:15, sellPrice:25, userId: u.id }
  ]});
  const dates = [6,5,4,3,2,1,0].map(i=> new Date(Date.now() - i*24*60*60*1000));
  for(let d of dates){
    await prisma.sales.create({ data: { date: d, amount: Math.floor(Math.random()*300)+100, userId: u.id } });
  }
  await prisma.feedback.create({ data: { rating:5, message:'Loving this dashboard', userId: u.id } });
  console.log('seeded');
}
main().finally(()=>prisma.$disconnect());
